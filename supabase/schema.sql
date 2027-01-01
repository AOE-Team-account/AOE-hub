-- AOEhub — Phase 2 database schema
--
-- Run this once in the Supabase SQL Editor (Dashboard → SQL Editor → New
-- query → paste this whole file → Run) on a freshly created project.
-- It is written to be safe to re-run (IF NOT EXISTS everywhere it can be).
--
-- Design notes (see "AOEhub memory from chat.md" for the full rationale):
--  - The hub has no points system (removed 2026-10-25); only plain counters
--    (views, downloads, followers, files) are kept.
--  - The hub launches with these tables empty; there is no seed data here
--    on purpose (see the "launches empty" note in the memory doc).

-- ============================================================================
-- Extensions
-- ============================================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()
create extension if not exists vector;     -- pgvector, for the RAG AI (Phase 6)

-- ============================================================================
-- profiles — public-facing user data, 1:1 with auth.users
-- ============================================================================

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null,
  display_name text,
  member_since timestamptz not null default now(),
  followers_count integer not null default 0,
  following_count integer not null default 0,
  files_count integer not null default 0,
  onboarding_experience text check (onboarding_experience in ('homeschooling', 'in-school', 'unschooling', 'want-to-know-more', 'new-way-of-learning', 'other')),
  -- A list of answers (migration 32): "What brought you here?" allows more than one.
  onboarding_reason text[] check (onboarding_reason is null or onboarding_reason <@ array['curriculum', 'community', 'philosophy', 'other', 'notsure']::text[]),
  referral_source text check (referral_source is null or referral_source in ('friend', 'web-search', 'social-media', 'youtube', 'other')),
  created_at timestamptz not null default now()
);

comment on table public.profiles is 'Public profile data. Row is created automatically on signup by handle_new_user().';

-- Onboarding Q1 widened from a homeschooling-experience scale to a broader
-- "what's your situation" question that also fits people who aren't
-- homeschooling at all (memory doc update). `alter ... add column if not
-- exists` is a no-op on a fresh install (the column above already has it);
-- this only matters for a project that ran schema.sql before this change.
alter table public.profiles add column if not exists referral_source text;
alter table public.profiles drop constraint if exists profiles_onboarding_experience_check;
alter table public.profiles add constraint profiles_onboarding_experience_check
  check (onboarding_experience in ('homeschooling', 'in-school', 'unschooling', 'want-to-know-more', 'new-way-of-learning', 'other'));
-- Upgrade for a project that ran schema.sql before migration 32 (no-op on a fresh install, where the column is already text[]).
alter table public.profiles drop constraint if exists profiles_onboarding_reason_check;
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles'
             and column_name = 'onboarding_reason' and data_type = 'text') then
    alter table public.profiles alter column onboarding_reason type text[]
      using case when onboarding_reason is null then null else array[onboarding_reason] end;
  end if;
end $$;

alter table public.profiles drop constraint if exists profiles_referral_source_check;
alter table public.profiles add constraint profiles_referral_source_check
  check (referral_source is null or referral_source in ('friend', 'web-search', 'social-media', 'youtube', 'other'));

-- Auto-create a profile row whenever someone signs up via Supabase Auth.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_age integer;
  v_lang text;
begin
  -- The sign-up form records an age attestation and terms acceptance as
  -- metadata. Anything under 13 is ignored (nobody can attest to that).
  v_age := case when (new.raw_user_meta_data ->> 'age_attested_min') ~ '^[0-9]{1,3}$'
                then (new.raw_user_meta_data ->> 'age_attested_min')::integer end;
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

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- Foundation for roles, moderation records and terms tracking
-- (project memory doc chat6: "Roles & moderation powers", Trust & safety,
--  and the marketplace "build-now rules"). Everything here is data-driven so
-- new roles, reasons and content kinds (e.g. a marketplace "listing") are
-- added as rows, not new if-statements.
-- ============================================================================

-- A schema the API does NOT expose. Supabase only publishes the `public`
-- schema over its REST/RPC interface, so helpers placed here can be used by
-- row-level-security policies and by other SQL functions but can never be
-- called by a browser. That matters for roles: "who is a Watcher or Deacon"
-- must stay secret (anonymity rule), and a public has_role(user, role) RPC
-- would let anyone ask it about anyone.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated, service_role;
alter default privileges in schema private revoke execute on functions from public;

-- AOE-SEC-07: a new function is NOT callable from the browser until it is
-- granted on purpose. Postgres (and Supabase) give EXECUTE on every new function
-- to everyone by default; these lines turn that off for functions created from
-- now on (the sweep near the end of this file still re-locks existing ones).
-- Helpers in the private schema stay usable by row-level-security policies.
-- (Run as postgres, as the Supabase SQL editor does. Functions created by the
-- platform's own supabase_admin role are not covered; the hub never creates any.)
-- Postgres's built-in "everyone may execute" default can only be removed globally:
alter default privileges for role postgres revoke execute on functions from public;
-- Supabase's own per-schema defaults (EXECUTE to anon and authenticated in public):
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
-- AOE-INF-08: new functions in the private schema are callable by the server only.
-- The few that row-level-security policies use are granted one by one at the end
-- of this file ("Private helpers").
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- First line of every server-only function (AOE-SEC-07). Only the hub's server
-- (service_role) passes; a call from the website (anon or authenticated) is refused,
-- and so is a call with no role at all (AOE-INF-10). To run one of these functions
-- by hand in the SQL editor, first run:
--   select set_config('request.jwt.claims', '{"role":"service_role"}', true);
-- in the same query.
create or replace function private.require_server()
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
end;
$$;

-- ---- Roles (independent flags; one row per role a person holds) -----------

create table if not exists public.role_definitions (
  code text primary key,
  label text not null,
  description text not null,
  is_reviewer boolean not null default false,
  is_public_badge boolean not null default false,
  sort_order integer not null default 0
);

comment on table public.role_definitions is 'The kinds of role that exist. Add a row to add a role (e.g. a seller role later); roles are independent of each other.';

insert into public.role_definitions (code, label, description, is_reviewer, is_public_badge, sort_order) values
  ('creator',  'Creator',  'Total power over the hub. Can comment, post and upload (since Dec 18, 2026). Invisible to everyone else.', true,  false, 1),
  ('watcher',  'Watcher',  'Sees every post, comment, file and report; can add a notice, warn, delete or dismiss. Invisible to everyone else.', true,  false, 2),
  ('deacon',   'Deacon',   'Like a Watcher, but for posts and comments only, never files. Invisible to everyone else.', true,  false, 3),
  ('answerer', 'Answerer', 'Posts, files and comments are pinned to the top. Shows the A badge.', false, true,  4),
  ('verified', 'Verified', 'The Creator agrees with their ideas. Shows the V badge; comments are highlighted.', false, true,  5)
on conflict (code) do update
  set label = excluded.label, description = excluded.description, is_reviewer = excluded.is_reviewer,
      is_public_badge = excluded.is_public_badge, sort_order = excluded.sort_order;

create table if not exists public.user_roles (
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null references public.role_definitions (code),
  granted_by uuid,
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);

create index if not exists user_roles_role_idx on public.user_roles (role);

-- Role checks used by policies and functions. SECURITY DEFINER so they can
-- read user_roles regardless of who is asking; living in `private` keeps them
-- off the public API.
create or replace function private.has_role(p_user_id uuid, p_role text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (select 1 from public.user_roles where user_id = p_user_id and role = p_role);
$$;

create or replace function private.is_reviewer(p_user_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.user_roles r join public.role_definitions d on d.code = r.role
     where r.user_id = p_user_id and d.is_reviewer
  );
$$;


-- The highest reviewer tier a person holds, for the activity log.
create or replace function private.top_reviewer_role(p_user_id uuid)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select r.role from public.user_roles r
   where r.user_id = p_user_id and r.role in ('creator', 'watcher', 'deacon')
   order by case r.role when 'creator' then 1 when 'watcher' then 2 else 3 end
   limit 1;
$$;

-- ---- Moderation reasons and reviewer permissions (data, not if-statements) --

-- One fixed list. `level` is what a warning with this reason counts as
-- (green/yellow/red) — the reviewer never picks the level. `applies_to` says
-- which actions the reason can be used for. `section` lets the marketplace
-- have its own list later (e.g. "paywalled" is a reason on the free boards
-- only). Rows marked "assumed" were not spelled out in the memory doc.
create table if not exists public.moderation_reasons (
  code text primary key,
  label text not null,
  level text check (level in ('green', 'yellow', 'red')),
  applies_to text[] not null default '{delete,warn}',
  section text not null default 'boards',
  sort_order integer not null default 0,
  active boolean not null default true,
  note text
);

insert into public.moderation_reasons (code, label, level, applies_to, sort_order, note) values
  ('scam',             'Scam or asking for money',                          'red',    '{delete,warn,suspend}', 10, null),
  ('harmful',          'Harmful content (as defined in the Terms and Conditions)', 'red',    '{delete,warn,suspend}', 20, null),
  ('inappropriate',    'Inappropriate content',                             'red',    '{delete,warn,suspend}', 30, 'Level assumed (memory doc chat6).'),
  ('child-safety',     'Child-safety concern',                              'red',    '{delete,warn,suspend}', 35, 'Added at Clara''s request 2026-10-11 (emergency suspension).'),
  ('wrong-ideas',      'Breaks a rule in the Terms and Conditions',               'yellow', '{delete,warn}', 40, 'Renamed 2026-10-31: the Terms and Conditions do not allow removal for "wrong ideas".'),
  ('ads',              'Ads or self-promotion',                             'yellow', '{delete,warn}', 50, null),
  ('paywalled',        'Paywalled or costs money',                          'yellow', '{delete,warn}', 60, 'Level assumed (memory doc chat6).'),
  ('copyright',        'Copyright — not their work',                        'yellow', '{delete,warn}', 70, 'Level assumed (memory doc chat6).'),
  ('off-topic',        'Off-topic / not education related',                 'green',  '{delete,warn}', 80, null),
  ('other',            'Something else that worries me (please explain)',   null,     '{delete}',      90, 'Delete only: a warning needs a reason that sets a level.'),
  ('no-violation',     'No rule was broken',                                null,     '{dismiss}',    110, 'DRAFT dismissal reason — Clara to edit.'),
  ('already-handled',  'Already handled',                                   null,     '{dismiss}',    120, 'DRAFT dismissal reason — Clara to edit.'),
  ('mistaken-report',  'The report was a mistake',                          null,     '{dismiss}',    130, 'DRAFT dismissal reason — Clara to edit.')
on conflict (code) do update
  set label = excluded.label, level = excluded.level, applies_to = excluded.applies_to,
      sort_order = excluded.sort_order, note = excluded.note;

-- What each reviewer role may do to each kind of content. `kind` is the kind
-- of the thing (file, post, comment, user), not the board it sits on.
create table if not exists public.reviewer_permissions (
  role text not null references public.role_definitions (code),
  kind text not null,
  action text not null check (action in ('view', 'notice', 'warn', 'delete', 'dismiss', 'suspend')),
  primary key (role, kind, action)
);

insert into public.reviewer_permissions (role, kind, action)
select r.role, k.kind, a.action
  from (values ('creator'), ('watcher')) as r(role)
  cross join (values ('file'), ('post'), ('comment')) as k(kind)
  cross join (values ('view'), ('notice'), ('warn'), ('delete'), ('dismiss')) as a(action)
on conflict do nothing;

insert into public.reviewer_permissions (role, kind, action)
select 'deacon', k.kind, a.action
  from (values ('post'), ('comment')) as k(kind)
  cross join (values ('view'), ('notice'), ('warn'), ('delete'), ('dismiss')) as a(action)
on conflict do nothing;

-- Reports about accounts go to the Creator only (the memory doc only gives
-- Watchers and Deacons post/comment/file reports).
insert into public.reviewer_permissions (role, kind, action) values
  ('creator', 'user', 'view'), ('creator', 'user', 'dismiss')
on conflict do nothing;

-- (private.reviewer_can is defined below, with the Creator-unlock and two-step checks.)

-- Report target types and content kinds are spelled differently.
create or replace function private.report_kind(p_target_type text)
returns text
language sql
immutable
as $$
  select case p_target_type when 'experience-post' then 'post' when 'profile-picture' then 'picture' else p_target_type end;
$$;

-- Who wrote a file post / experience post / comment (null for anything else).
create or replace function private.item_author(p_kind text, p_id uuid)
returns uuid
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  -- plpgsql (not sql) so this can be created before the content tables exist.
  return case p_kind
    when 'file'    then (select author_id from public.file_posts where id = p_id)
    when 'post'    then (select author_id from public.experience_posts where id = p_id)
    when 'comment' then (select author_id from public.comments where id = p_id)
    when 'user'    then p_id
    when 'picture' then p_id
  end;
end;
$$;

grant execute on function private.has_role(uuid, text) to anon, authenticated, service_role;
grant execute on function private.is_reviewer(uuid) to anon, authenticated, service_role;
grant execute on function private.report_kind(text) to anon, authenticated, service_role;
grant execute on function private.item_author(text, uuid) to anon, authenticated, service_role;
grant execute on function private.top_reviewer_role(uuid) to service_role;

-- ---- Activity log (append-only; only the Creator can read it) --------------

-- One row per reviewer action: what, when, who. Generic on purpose (an event
-- type plus details) so order/payout events can use it later. Nothing
-- references profiles, so the record survives an account being deleted.
-- Undoing something never edits a row: it appends a new row whose `undoes`
-- points at the original.
create table if not exists public.activity_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor_id uuid,
  actor_role text,
  action text not null,
  target_kind text,
  target_id uuid,
  subject_user_id uuid,
  reason_code text,
  details jsonb not null default '{}'::jsonb,
  undoes bigint references public.activity_log (id)
);

create unique index if not exists activity_log_undoes_key on public.activity_log (undoes) where undoes is not null;
create index if not exists activity_log_target_idx on public.activity_log (target_kind, target_id, id);
create index if not exists activity_log_created_idx on public.activity_log (created_at desc);
create index if not exists activity_log_subject_idx on public.activity_log (subject_user_id);

create or replace function private.activity_log_is_append_only()
returns trigger
language plpgsql
as $$
begin
  -- Only the 30-day purge of an erased account (public.purge_expired) may remove rows.
  if tg_op = 'DELETE' and current_setting('app.purge_ok', true) = 'on' then return old; end if;
  raise exception 'The activity log is append-only.';
end;
$$;

drop trigger if exists activity_log_no_change on public.activity_log;
create trigger activity_log_no_change before update or delete on public.activity_log
  for each row execute function private.activity_log_is_append_only();

drop trigger if exists activity_log_no_truncate on public.activity_log;
create trigger activity_log_no_truncate before truncate on public.activity_log
  for each statement execute function private.activity_log_is_append_only();

-- The only way a row gets in. Not granted to anyone: it is called from inside
-- the SECURITY DEFINER functions below.
create or replace function private.log_activity(
  p_actor uuid,
  p_action text,
  p_target_kind text,
  p_target_id uuid,
  p_subject uuid,
  p_reason text,
  p_details jsonb,
  p_undoes bigint default null
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  insert into public.activity_log (actor_id, actor_role, action, target_kind, target_id, subject_user_id, reason_code, details, undoes)
  values (p_actor, private.top_reviewer_role(p_actor), p_action, p_target_kind, p_target_id, p_subject, p_reason, coalesce(p_details, '{}'::jsonb), p_undoes)
  returning id into v_id;
  return v_id;
end;
$$;

alter table public.activity_log enable row level security;
revoke all on public.activity_log from anon, authenticated;
grant select on public.activity_log to authenticated;

drop policy if exists "only the Creator reads the activity log" on public.activity_log;
create policy "only the Creator reads the activity log" on public.activity_log
  for select using (private.has_role(auth.uid(), 'creator'));

-- ---- Terms, policies and age attestation ------------------------------------

-- Which version of each document exists. `scope` says what accepting it
-- unlocks: 'hub' for the whole site, 'marketplace' later for buying/selling
-- only, so a new version can gate one feature without locking everyone out.
create table if not exists public.terms_versions (
  kind text not null check (kind in ('terms', 'content-policy', 'safety-policy', 'privacy', 'community', 'copyright')),
  version text not null,
  scope text not null default 'hub' check (scope in ('hub', 'marketplace')),
  published_at timestamptz not null default now(),
  summary text,
  primary key (kind, version)
);

insert into public.terms_versions (kind, version, scope, summary) values
  ('terms',         'draft-1', 'hub', 'Placeholder until the final Terms of Service text is approved.'),
  ('content-policy','draft-1', 'hub', 'Placeholder until the final content policy text is approved.'),
  ('safety-policy', 'draft-1', 'hub', 'Placeholder until the final safety policy text is approved.'),
  ('privacy',       'draft-1', 'hub', 'Placeholder until the final Privacy Policy text is approved.'),
  ('community',     'draft-1', 'hub', 'Placeholder until the final Community Policy text is approved.'),
  ('copyright',     'draft-1', 'hub', 'Placeholder until the final Copyright and Takedown Policy text is approved.')
on conflict (kind, version) do nothing;

create table if not exists public.terms_acceptances (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  version text not null,
  accepted_at timestamptz not null default now(),
  primary key (user_id, kind, version),
  foreign key (kind, version) references public.terms_versions (kind, version)
);

-- Age attestation is its own explicit field (13+ now) so an 18+ confirmation
-- can be added later for selling.
alter table public.profiles add column if not exists age_attested_min integer check (age_attested_min is null or age_attested_min >= 13);
alter table public.profiles add column if not exists age_attested_at timestamptz;

-- Where the member says they are using the hub from (their own statement, not
-- checked): only decides which free-AI-key instructions are shown. Required at
-- sign-up, changeable in Settings. It is personal information (Privacy Policy).
alter table public.profiles add column if not exists region text check (region is null or region in ('china', 'world'));

-- The member's chosen interface language (so it follows them to a new device).
alter table public.profiles add column if not exists language text check (language is null or language ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$');

alter table public.terms_versions enable row level security;
alter table public.terms_acceptances enable row level security;
revoke all on public.terms_versions, public.terms_acceptances from anon, authenticated;
grant select on public.terms_versions to anon, authenticated;
grant select on public.terms_acceptances to authenticated;

drop policy if exists "terms versions are public" on public.terms_versions;
create policy "terms versions are public" on public.terms_versions for select using (true);

drop policy if exists "people see their own acceptances" on public.terms_acceptances;
create policy "people see their own acceptances" on public.terms_acceptances
  for select using (auth.uid() = user_id);

-- ---- Consent records (policy item 1; Leo's rules of 27 Nov 2026) -----------
-- One "I agree" box covers the Terms and Conditions AND the Copyright and
-- Takedown Policy. The Privacy Policy is shown as a notice, not agreed to.
-- One row per agreement, with only what the policies name: account id, both
-- version numbers, the time (timestamptz = an exact UTC instant), how
-- ('signup' or 'reconsent_after_change') and the screen language. No IP address.
-- 'imported_legacy' marks rows copied once from the old per-document table
-- terms_acceptances (which is no longer written).
-- No foreign key to the account, on purpose: the rows must outlive the 30-day
-- erase of a closed account. When the account is erased, account_closed_at is
-- set to the day it was closed; purge_closed_consent_records() removes the rows
-- consent_retention_after_close_days (hub_settings, default 365 = 1 year) later.
-- Members read only their own rows. Nobody writes them from the browser: sign-up
-- goes through handle_new_user(), re-agreeing through the server (record_consent).
-- A new document version asks members again ONLY when it is material:
--   insert into public.terms_versions (kind, version, scope, summary, material)
--   values ('terms', '1.1', 'hub', 'Typo fixes', false);   -- no new tick
alter table public.terms_versions add column if not exists material boolean not null default true;

create table if not exists public.consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  terms_version text not null check (length(terms_version) between 1 and 64),
  copyright_version text not null check (length(copyright_version) between 1 and 64),
  accepted_at timestamptz not null default now(),
  method text not null check (method in ('signup', 'reconsent_after_change', 'imported_legacy')),
  ui_language text check (ui_language is null or (length(ui_language) <= 35 and ui_language ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$')),
  account_closed_at timestamptz
);
create index if not exists consent_records_user_idx on public.consent_records (user_id, accepted_at desc);
create index if not exists consent_records_closed_idx on public.consent_records (account_closed_at) where account_closed_at is not null;

-- Evidence is never edited: the only change allowed is setting the closing date
-- once, and rows are deleted only by purge_closed_consent_records().
create or replace function private.consent_records_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.consent_purge_ok', true) = 'on' then return old; end if;
    raise exception 'Consent records are kept as evidence and cannot be deleted.' using errcode = '42501';
  end if;
  if (new.id, new.user_id, new.terms_version, new.copyright_version, new.accepted_at, new.method, new.ui_language)
       is distinct from (old.id, old.user_id, old.terms_version, old.copyright_version, old.accepted_at, old.method, old.ui_language)
     or (old.account_closed_at is not null and new.account_closed_at is distinct from old.account_closed_at) then
    raise exception 'Consent records cannot be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists consent_records_no_change on public.consent_records;
create trigger consent_records_no_change before update or delete on public.consent_records
  for each row execute function private.consent_records_guard();

-- When an account is erased (the 30-day purge, or by hand), its consent rows
-- stay and start their retention clock from the day the account was closed.
create or replace function private.stamp_consent_on_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.consent_records
     set account_closed_at = case when old.account_status = 'deleted' and old.account_status_changed_at is not null
                                  then old.account_status_changed_at else now() end
   where user_id = old.id and account_closed_at is null;
  return old;
end;
$$;
drop trigger if exists profiles_stamp_consent_on_erase on public.profiles;
create trigger profiles_stamp_consent_on_erase after delete on public.profiles
  for each row execute function private.stamp_consent_on_account_erase();

alter table public.consent_records enable row level security;
revoke all on public.consent_records from public, anon, authenticated, service_role;
grant select on public.consent_records to authenticated, service_role;
drop policy if exists "members read their own consent records" on public.consent_records;
create policy "members read their own consent records" on public.consent_records
  for select to authenticated using (auth.uid() = user_id);

-- The current version of a hub document ('terms' or 'copyright').
create or replace function private.current_policy_version(p_kind text)
returns text
language sql
stable
set search_path = public
as $$
  select tv.version from public.terms_versions tv
   where tv.kind = p_kind and tv.scope = 'hub' and tv.published_at <= now()
   order by tv.published_at desc, tv.version desc
   limit 1;
$$;

-- True when the member has no agreement yet, or a MATERIAL version of the Terms
-- or the Copyright Policy was published after the newest version of it they agreed to.
create or replace function private.needs_reconsent(p_user uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  with agreed as (
    select (select max(x.published_at) from public.consent_records r
              join public.terms_versions x on x.kind = 'terms' and x.scope = 'hub' and x.version = r.terms_version
             where r.user_id = p_user) as terms_at,
           (select max(x.published_at) from public.consent_records r
              join public.terms_versions x on x.kind = 'copyright' and x.scope = 'hub' and x.version = r.copyright_version
             where r.user_id = p_user) as copyright_at
  )
  select p_user is not null and exists (
    select 1 from public.terms_versions tv, agreed a
     where tv.scope = 'hub' and tv.material and tv.published_at <= now()
       and ((tv.kind = 'terms' and tv.published_at > coalesce(a.terms_at, '-infinity'))
         or (tv.kind = 'copyright' and tv.published_at > coalesce(a.copyright_at, '-infinity')))
  );
$$;
revoke execute on function private.consent_records_guard() from public, anon, authenticated;
revoke execute on function private.stamp_consent_on_account_erase() from public, anon, authenticated;
revoke execute on function private.current_policy_version(text) from public, anon, authenticated;
revoke execute on function private.needs_reconsent(uuid) from public, anon, authenticated;

-- One-time copy of the old per-document acceptances: members who agreed to both
-- the Terms and the Copyright Policy keep that evidence (newest version of each).
-- Runs again harmlessly (members who already have a record are skipped).
insert into public.consent_records (user_id, terms_version, copyright_version, accepted_at, method)
select t.user_id, t.version, c.version, greatest(t.accepted_at, c.accepted_at), 'imported_legacy'
  from (select distinct on (a.user_id) a.user_id, a.version, a.accepted_at
          from public.terms_acceptances a where a.kind = 'terms' order by a.user_id, a.accepted_at desc) t
  join (select distinct on (a.user_id) a.user_id, a.version, a.accepted_at
          from public.terms_acceptances a where a.kind = 'copyright' order by a.user_id, a.accepted_at desc) c
    on c.user_id = t.user_id
 where not exists (select 1 from public.consent_records r where r.user_id = t.user_id);

alter table public.role_definitions enable row level security;
alter table public.user_roles enable row level security;
alter table public.moderation_reasons enable row level security;
alter table public.reviewer_permissions enable row level security;
revoke all on public.role_definitions, public.user_roles, public.moderation_reasons, public.reviewer_permissions from anon, authenticated;
grant select on public.role_definitions, public.user_roles, public.moderation_reasons to anon, authenticated;
grant select on public.reviewer_permissions to authenticated;

drop policy if exists "role definitions are public" on public.role_definitions;
create policy "role definitions are public" on public.role_definitions for select using (true);

-- Anonymity rule: only the A and V badges are ever visible. Everyone can see
-- who holds a public-badge role; anything else is visible to the person
-- themselves and to the Creator alone.
drop policy if exists "roles are visible only as badges, to oneself, or to the Creator" on public.user_roles;
create policy "roles are visible only as badges, to oneself, or to the Creator" on public.user_roles
  for select using (
    auth.uid() = user_id
    or private.has_role(auth.uid(), 'creator')
    or exists (select 1 from public.role_definitions d where d.code = role and d.is_public_badge)
  );

drop policy if exists "moderation reasons are readable" on public.moderation_reasons;
create policy "moderation reasons are readable" on public.moderation_reasons for select using (true);

drop policy if exists "reviewers read the permission table" on public.reviewer_permissions;
create policy "reviewers read the permission table" on public.reviewer_permissions
  for select using (private.is_reviewer(auth.uid()));

-- ---- Account standing, warnings, restrictions, notices (chat6 "Warnings") ---

-- active: normal. suspended: emergency suspension pending the Creator's review.
-- deleted: disabled and hidden; erased for good after 30 days (purge_expired).
alter table public.profiles add column if not exists account_status text not null default 'active'
  check (account_status in ('active', 'suspended', 'deleted'));
alter table public.profiles add column if not exists account_status_reason text;
alter table public.profiles add column if not exists account_status_by uuid;
alter table public.profiles add column if not exists account_status_changed_at timestamptz;

-- "Suspend" is a reviewer action too (Watchers and the Creator; not Deacons).
alter table public.reviewer_permissions drop constraint if exists reviewer_permissions_action_check;
alter table public.reviewer_permissions add constraint reviewer_permissions_action_check
  check (action in ('view', 'notice', 'warn', 'delete', 'dismiss', 'suspend'));
insert into public.reviewer_permissions (role, kind, action) values
  ('creator', 'user', 'suspend'), ('watcher', 'user', 'suspend')
on conflict do nothing;

-- One row per warning. No foreign key to profiles: the record, like the
-- activity log, must outlive the account. Only "undone" may ever change.
create table if not exists public.warnings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  item_kind text not null check (item_kind in ('file', 'post', 'comment')),
  item_id uuid,
  reason_code text not null references public.moderation_reasons (code),
  level text not null check (level in ('green', 'yellow', 'red')),
  issued_by uuid,
  issued_role text,
  snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid
);

create index if not exists warnings_user_idx on public.warnings (user_id) where undone_at is null;
create index if not exists warnings_user_all_idx on public.warnings (user_id, created_at);

create or replace function private.warnings_are_evidence()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.purge_ok', true) = 'on' then return old; end if;
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'Warnings are evidence and cannot be deleted.';
  end if;
  if old.undone_at is not null
     or new.undone_at is null
     or (to_jsonb(new) - 'undone_at' - 'undone_by') <> (to_jsonb(old) - 'undone_at' - 'undone_by') then
    raise exception 'A warning can only be marked as undone.';
  end if;
  return new;
end;
$$;

drop trigger if exists warnings_protect on public.warnings;
create trigger warnings_protect before update or delete on public.warnings
  for each row execute function private.warnings_are_evidence();
drop trigger if exists warnings_no_truncate on public.warnings;
create trigger warnings_no_truncate before truncate on public.warnings
  for each statement execute function private.warnings_are_evidence();

-- A one-week restriction: cannot post, upload or comment; can still read and
-- download. Applies once when the red count crosses 3.
create table if not exists public.restrictions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  caused_by_warning uuid,
  set_by uuid,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  lifted_at timestamptz,
  lifted_reason text
);

create index if not exists restrictions_user_idx on public.restrictions (user_id, ends_at);

-- Watchers and Deacons may report an account to the Creator at 5 red.
create table if not exists public.account_referrals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  reported_by uuid not null,
  created_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'deleted', 'dismissed')),
  decided_by uuid,
  decided_at timestamptz
);

create unique index if not exists account_referrals_one_open on public.account_referrals (user_id) where status = 'open';

-- The current notice on a post, file or comment. Names the tier, never the
-- person (anonymity rule); who set it and what it replaced live in the
-- activity log, which only the Creator reads.
create table if not exists public.item_notices (
  item_kind text not null check (item_kind in ('file', 'post', 'comment')),
  item_id uuid not null,
  body text not null check (char_length(body) between 1 and 500),
  tier text not null check (tier in ('watcher', 'deacon', 'creator')),
  set_at timestamptz not null default now(),
  primary key (item_kind, item_id)
);

alter table public.warnings enable row level security;
alter table public.restrictions enable row level security;
alter table public.account_referrals enable row level security;
alter table public.item_notices enable row level security;

drop policy if exists "people see their own restrictions" on public.restrictions;
create policy "people see their own restrictions" on public.restrictions
  for select using (auth.uid() = user_id);

drop policy if exists "notices are public" on public.item_notices;
create policy "notices are public" on public.item_notices for select using (true);

-- "From verified voices": a Verified member may pin ONE post and, separately,
-- ONE file of their own. Self-chosen, never algorithmic, never touches search.
-- A notice or a warning on the pinned item clears the pin for good; clearing
-- the notice or restoring the role does not bring it back.
create table if not exists public.verified_pins (
  user_id uuid not null references public.profiles (id) on delete cascade,
  board text not null check (board in ('file', 'post')),
  item_id uuid not null,
  pinned_at timestamptz not null default now(),
  primary key (user_id, board)
);

alter table public.verified_pins enable row level security;
drop policy if exists "verified pins are public" on public.verified_pins;
create policy "verified pins are public" on public.verified_pins for select using (true);

create or replace function private.clear_pins_for_item(p_kind text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_kind in ('file', 'post') then
    delete from public.verified_pins where board = p_kind and item_id = p_id;
  end if;
end;
$$;

-- Standing helpers. plpgsql where they touch tables created further down.
create or replace function private.warning_counts(p_user uuid)
returns table (green_raw integer, yellow_raw integer, red_raw integer, green integer, yellow integer, red integer)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  g integer;
  y integer;
  r integer;
  ey integer;
begin
  select count(*) filter (where level = 'green'),
         count(*) filter (where level = 'yellow'),
         count(*) filter (where level = 'red')
    into g, y, r
    from public.warnings
   where user_id = p_user and undone_at is null;
  -- 10 green = 1 yellow; 5 yellow (including those) = 1 red. History is never
  -- rewritten: only the displayed count converts.
  ey := y + g / 10;
  return query select g, y, r, g % 10, ey % 5, r + ey / 5;
end;
$$;

create or replace function private.record_text(p_user uuid)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select format('%s red · %s yellow · %s green', c.red, c.yellow, c.green) from private.warning_counts(p_user) c;
$$;

create or replace function private.is_restricted(p_user uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.restrictions
     where user_id = p_user and lifted_at is null and ends_at > now()
  );
$$;

create or replace function private.author_is_active(p_user uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((select account_status = 'active' from public.profiles where id = p_user), false);
$$;

-- May this account post, upload or comment right now? Decided by account
-- standing, never by role lists. Since migration 56 (Dec 18, 2026) the Creator
-- account can comment, post and upload too (owner decision).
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

create or replace function private.notify_creators(p_body text, p_kind text, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (user_id, body, kind, data)
  select user_id, p_body, p_kind, coalesce(p_data, '{}'::jsonb) from public.user_roles where role = 'creator';
end;
$$;

-- The AI must never quote content from a suspended or deleted account.
create or replace function private.drop_kb_for_author(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents
   where (source_type = 'file-post' and source_id in (select id from public.file_posts where author_id = p_user))
      or (source_type = 'experience-post' and source_id in (select id from public.experience_posts where author_id = p_user))
      or (source_type = 'community-answer' and source_id in (select id from public.comments where author_id = p_user));
end;
$$;

grant execute on function private.warning_counts(uuid) to authenticated, service_role;
grant execute on function private.record_text(uuid) to authenticated, service_role;
grant execute on function private.is_restricted(uuid) to anon, authenticated, service_role;
grant execute on function private.author_is_active(uuid) to anon, authenticated, service_role;
grant execute on function private.can_participate(uuid) to anon, authenticated, service_role;

-- ============================================================================
-- Creator access (chat6: "Access to the Creator panel", "If the Creator is
-- locked out", "Staff-account protection"). The Creator role alone is not
-- enough to use Creator powers: the session must also have passed two-step
-- sign-in (authenticator app) AND the access code, and must not have been idle
-- for more than 30 minutes. Everything is checked here, in the database, on
-- every Creator action — hiding a button is never the protection.
-- ============================================================================

create table if not exists public.hub_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- Watchers and Deacons need two-step sign-in (recommended in the memory doc).
-- The Creator can switch this off from the Hub tab.
insert into public.hub_settings (key, value) values ('require_2fa_staff', 'true'::jsonb)
on conflict (key) do nothing;

-- The access code, hashed like a password. One row, only for the Creator.
create table if not exists public.creator_access (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  code_hash text not null,
  updated_at timestamptz not null default now()
);

-- A Creator session that has passed the second step. Keyed by the sign-in
-- session id inside the login token, so a new login must pass it again.
create table if not exists public.creator_sessions (
  session_id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  via text not null check (via in ('code', 'recovery')),
  verified_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);

create table if not exists public.creator_recovery_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  key_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

create index if not exists creator_recovery_keys_user_idx on public.creator_recovery_keys (user_id) where used_at is null;

create table if not exists public.creator_security_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid not null,
  kind text not null,
  details jsonb not null default '{}'::jsonb
);

create index if not exists creator_security_events_idx on public.creator_security_events (user_id, kind, at desc);

alter table public.hub_settings enable row level security;
alter table public.creator_access enable row level security;
alter table public.creator_sessions enable row level security;
alter table public.creator_recovery_keys enable row level security;
alter table public.creator_security_events enable row level security;
-- No client policies on any of these: they are reached only through the
-- functions below.

create or replace function private.session_id()
returns uuid
language sql
stable
as $$
  select nullif(auth.jwt() ->> 'session_id', '')::uuid;
$$;

create or replace function private.is_aal2()
returns boolean
language sql
stable
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

create or replace function private.setting_true(p_key text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((select (value)::text = 'true' from public.hub_settings where key = p_key), false);
$$;

-- Is this request a fully unlocked Creator session? Role + (two-step or a
-- recovery-key session) + a live, non-idle session row. With p_touch the
-- idle clock is restarted; policies pass false.
create or replace function private.creator_unlocked(p_touch boolean default false)
returns boolean
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_sid uuid := private.session_id();
  v_via text;
begin
  if v_uid is null or v_sid is null then return false; end if;
  if not private.has_role(v_uid, 'creator') then return false; end if;
  select via into v_via from public.creator_sessions
   where session_id = v_sid and user_id = v_uid and last_used_at > now() - interval '30 minutes';
  if not found then return false; end if;
  -- A code session also needs the second authentication step on this login.
  if v_via = 'code' and not private.is_aal2() then return false; end if;
  if p_touch then
    update public.creator_sessions set last_used_at = now() where session_id = v_sid;
  end if;
  return true;
end;
$$;

-- Reviewer permission check, now with the extra protections: the Creator
-- must be unlocked, and Watchers/Deacons must have passed two-step sign-in
-- (when the hub setting is on).
create or replace function private.reviewer_can(p_user_id uuid, p_kind text, p_action text)
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_role text;
begin
  for v_role in
    select r.role
      from public.user_roles r
      join public.reviewer_permissions p on p.role = r.role
     where r.user_id = p_user_id and p.kind = p_kind and p.action = p_action
  loop
    if v_role = 'creator' then
      if p_user_id = auth.uid() and private.creator_unlocked(false) then return true; end if;
    elsif private.setting_true('require_2fa_staff') then
      if p_user_id = auth.uid() and private.is_aal2() then return true; end if;
    else
      return true;
    end if;
  end loop;
  return false;
end;
$$;

grant execute on function private.session_id() to anon, authenticated, service_role;
grant execute on function private.is_aal2() to anon, authenticated, service_role;
grant execute on function private.setting_true(text) to anon, authenticated, service_role;
grant execute on function private.creator_unlocked(boolean) to anon, authenticated, service_role;
grant execute on function private.reviewer_can(uuid, text, text) to anon, authenticated, service_role;

-- (There is no "admin" role: only Creator, Watcher, Deacon, Answerer and Verified.)
drop function if exists public.am_i_admin();

-- The Creator sees everyone's roles only from an unlocked session.
drop policy if exists "roles are visible only as badges, to oneself, or to the Creator" on public.user_roles;
create policy "roles are visible only as badges, to oneself, or to the Creator" on public.user_roles
  for select using (
    auth.uid() = user_id
    or private.creator_unlocked(false)
    or exists (select 1 from public.role_definitions d where d.code = role and d.is_public_badge)
  );

drop policy if exists "only the Creator reads the activity log" on public.activity_log;
create policy "only the Creator reads the activity log" on public.activity_log
  for select using (private.creator_unlocked(false));




-- ============================================================================
-- follows
-- ============================================================================

create table if not exists public.follows (
  follower_id uuid not null references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);

-- ============================================================================
-- File Board
-- ============================================================================

create table if not exists public.file_posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  description text not null,
  section text not null check (section in ('curriculum', 'games', 'books', 'cards', 'songs', 'art', 'printables', 'apps')),
  media_type text not null check (media_type in ('document', 'image', 'audio', 'video', 'game', 'app')),
  authorship text not null check (authorship in ('original', 'remix', 'notmine')),
  remix_of_post_id uuid references public.file_posts (id) on delete set null,
  views integer not null default 0,
  changelog jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);

create index if not exists file_posts_author_id_idx on public.file_posts (author_id);
create index if not exists file_posts_section_idx on public.file_posts (section);
create index if not exists file_posts_created_at_idx on public.file_posts (created_at desc);

create table if not exists public.file_assets (
  id uuid primary key default gen_random_uuid(),
  file_post_id uuid not null references public.file_posts (id) on delete cascade,
  label text not null,
  storage_path text,          -- set once Phase 3 wires up R2 / Internet Archive
  mime_type text,
  downloads integer not null default 0,
  scan_status text not null default 'pending' check (scan_status in ('pending', 'clean', 'flagged')),
  created_at timestamptz not null default now()
);

-- Added in the Phase 3 pass: which of the two storage backends holds this
-- asset (see src/lib/storage/router.ts for the size-based routing logic),
-- and its size for display + for that same routing decision on any future
-- re-upload. `alter table ... add column if not exists` so this stays safe
-- to re-run even on a project that already has file_assets from Phase 2.
alter table public.file_assets add column if not exists storage_backend text check (storage_backend in ('r2', 'internet-archive'));
alter table public.file_assets add column if not exists size_bytes bigint;
-- VirusTotal's analysis id for a still-"pending" scan, so a later check
-- (see the /api/cron/check-pending-scans route) can poll for the result
-- without needing the original file bytes again. Cleared once resolved.
alter table public.file_assets add column if not exists scan_analysis_id text;

create index if not exists file_assets_file_post_id_idx on public.file_assets (file_post_id);

-- ============================================================================
-- Step 7: "Made with AI" label, "Other" choices, and link-outs
-- ============================================================================
alter table public.file_posts add column if not exists made_with_ai boolean not null default false;

-- "Other" for a section or media type that none of the choices fit.
alter table public.file_posts drop constraint if exists file_posts_section_check;
alter table public.file_posts add constraint file_posts_section_check
  check (section in ('curriculum', 'games', 'books', 'cards', 'songs', 'art', 'printables', 'apps', 'other'));
alter table public.file_posts drop constraint if exists file_posts_media_type_check;
alter table public.file_posts add constraint file_posts_media_type_check
  check (media_type in ('document', 'image', 'audio', 'video', 'game', 'app', 'other'));

-- A link-out: the "file" is a link to another website (for files too big to
-- upload, or hosted elsewhere). Nothing is stored or scanned by the hub, so
-- the row has no storage_path and cannot be downloaded through the hub;
-- scan_status is 'clean' only so that the row is visible (the page labels it
-- "Hosted outside AOEhub").
alter table public.file_assets add column if not exists is_link boolean not null default false;
alter table public.file_assets add column if not exists link_url text;
alter table public.file_assets add column if not exists link_host text;

-- A hosted game: the uploaded .zip was unpacked into storage under game_prefix and is
-- played from the hub's separate play address (only once scan_status is 'clean').
alter table public.file_assets add column if not exists is_game boolean not null default false;
alter table public.file_assets add column if not exists game_prefix text;

-- The websites a link-out may point to. Editable by the Creator.
create table if not exists public.approved_link_hosts (
  host text primary key check (host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'),
  name text not null check (char_length(name) between 1 and 80),
  active boolean not null default true,
  added_at timestamptz not null default now()
);
alter table public.approved_link_hosts enable row level security;
drop policy if exists "approved link hosts are public" on public.approved_link_hosts;
create policy "approved link hosts are public" on public.approved_link_hosts for select using (active);

insert into public.approved_link_hosts (host, name) values
  ('github.com', 'GitHub'),
  ('github.io', 'GitHub Pages'),
  ('itch.io', 'itch.io'),
  ('store.steampowered.com', 'Steam'),
  ('play.unity.com', 'Unity Play')
on conflict (host) do nothing;



comment on column public.file_assets.scan_status is 'Virus scan gate (ClamAV scanner) — only "clean" assets are ever downloadable.';
comment on column public.file_assets.storage_backend is 'Which S3-compatible backend actually holds the bytes: Cloudflare R2 (small files) or Internet Archive (large files).';

-- ============================================================================
-- Experience Board
-- ============================================================================

create table if not exists public.experience_posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  category text check (category in ('philosophy', 'starting-out', 'milestones', 'struggles', 'curriculum-reviews', 'reflections', 'just-sharing')),
  title text,
  body text not null,
  views integer not null default 0,
  pinned boolean not null default false,
  is_announcement boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists experience_posts_author_id_idx on public.experience_posts (author_id);
create index if not exists experience_posts_created_at_idx on public.experience_posts (created_at desc);

comment on column public.experience_posts.is_announcement is 'Creator-only pinned announcements — enforced by the announcement_author_must_be_creator trigger below.';

create or replace function public.announcement_author_must_be_creator()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_announcement and not private.has_role(new.author_id, 'creator') then
    raise exception 'Only the Creator may post announcements';
  end if;
  return new;
end;
$$;

drop trigger if exists experience_posts_announcement_check on public.experience_posts;
create trigger experience_posts_announcement_check
  before insert or update on public.experience_posts
  for each row execute function public.announcement_author_must_be_creator();
drop function if exists public.announcement_author_must_be_admin();

-- ============================================================================
-- Comments — shared by File Board and Experience Board
-- ============================================================================

create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  parent_type text not null check (parent_type in ('file', 'experience-post')),
  parent_id uuid not null,
  parent_comment_id uuid references public.comments (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  type text not null check (type in ('question', 'suggestion', 'sharing')),
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists comments_parent_idx on public.comments (parent_type, parent_id);

-- ============================================================================
-- Reports
-- ============================================================================

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('file', 'experience-post', 'comment', 'user')),
  target_id uuid not null,
  reason text not null check (reason in ('scam', 'off-topic', 'inappropriate', 'paywalled', 'copyright', 'other')),
  details text,
  reported_by uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'dismissed', 'resolved')),
  created_at timestamptz not null default now()
);

create index if not exists reports_status_idx on public.reports (status);

-- ----------------------------------------------------------------------------
-- Trash (soft delete). A reviewer's deletion hides an item instead of
-- removing the row, so the Creator can restore it exactly as it was. The
-- public read policies below hide anything with deleted_at set; the Creator
-- reads the trash through list_trash(). (A member deleting their own post
-- still removes it for good, as before.)
-- ----------------------------------------------------------------------------
alter table public.file_posts
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid,
  add column if not exists deleted_reason text;
alter table public.experience_posts
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid,
  add column if not exists deleted_reason text;
alter table public.comments
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid,
  add column if not exists deleted_reason text;

create index if not exists file_posts_deleted_idx on public.file_posts (deleted_at) where deleted_at is not null;
create index if not exists experience_posts_deleted_idx on public.experience_posts (deleted_at) where deleted_at is not null;
create index if not exists comments_deleted_idx on public.comments (deleted_at) where deleted_at is not null;


-- ----------------------------------------------------------------------------
-- Groups were removed entirely (project memory doc chat5, 2026-10-08).
-- Older databases still have the groups tables, so this removes them. Every
-- statement is a no-op once the objects are gone, so re-running is safe.
-- (is_group_member() and group_member_count() are dropped further down,
-- after the comment policies that used to call them have been rewritten.)
-- ----------------------------------------------------------------------------
delete from public.comments where parent_type = 'group';
alter table public.comments drop constraint if exists comments_parent_type_check;
alter table public.comments add constraint comments_parent_type_check
  check (parent_type in ('file', 'experience-post'));

delete from public.reports where target_type = 'group';
alter table public.reports drop constraint if exists reports_target_type_check;
alter table public.reports add constraint reports_target_type_check
  check (target_type in ('file', 'experience-post', 'comment', 'user', 'profile-picture'));

drop trigger if exists reports_sync_group_flag on public.reports;
drop function if exists public.sync_group_reported_flag();
drop table if exists public.group_invites;
drop table if exists public.group_members;
drop table if exists public.groups;
drop function if exists public.creator_must_be_eligible_for_group();
drop function if exists public.add_creator_as_group_member();
alter table public.profiles drop column if exists groups_count;

-- (The old admin_notify_user() was replaced by warn_user() and notices.)
drop function if exists public.admin_notify_user(uuid, text);

-- ============================================================================
-- View and download counters (there are no points; these are plain counts)
-- ============================================================================

-- Dedup table for "one counted view per person per day": a row here means that
-- viewer already counted for that content today.
create table if not exists public.post_views (
  target_type text not null,
  target_id uuid not null,
  viewer_id uuid not null references public.profiles (id) on delete cascade,
  viewed_on date not null default current_date,
  primary key (target_type, target_id, viewer_id, viewed_on)
);

-- Call this from the app whenever a signed-in user opens a file or
-- experience post. Silently no-ops on a duplicate same-day view.
create or replace function public.record_view(
  p_target_type text,
  p_target_id uuid,
  p_viewer_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  is_new_view_today boolean;
begin
  -- The counter only moves for a genuinely new view (this viewer, this
  -- content, today), not on every page load or refresh.
  insert into public.post_views (target_type, target_id, viewer_id)
  values (p_target_type, p_target_id, p_viewer_id)
  on conflict do nothing
  returning true into is_new_view_today;

  if not coalesce(is_new_view_today, false) then
    return;
  end if;

  if p_target_type = 'file' then
    update public.file_posts set views = views + 1 where id = p_target_id;
  elsif p_target_type = 'experience-post' then
    update public.experience_posts set views = views + 1 where id = p_target_id;
  else
    raise exception 'record_view: unsupported target_type %', p_target_type;
  end if;
end;
$$;
revoke execute on function public.record_view(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.record_view(text, uuid, uuid) to service_role;

-- Call this from the app when a signed-in user downloads a file asset.
create or replace function public.record_download(p_asset_id uuid, p_downloader_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  is_new_today boolean;
begin
  -- One counted download per person per file per day, so scripted repeat
  -- downloads cannot inflate the counter. (Server-only function.)
  insert into public.post_views (target_type, target_id, viewer_id)
  values ('download', p_asset_id, p_downloader_id)
  on conflict do nothing
  returning true into is_new_today;
  if not coalesce(is_new_today, false) then
    return;
  end if;

  update public.file_assets set downloads = downloads + 1 where id = p_asset_id;
end;
$$;
revoke execute on function public.record_download(uuid, uuid) from public, anon, authenticated;
grant execute on function public.record_download(uuid, uuid) to service_role;

-- Points were removed from the hub (2026-10-25). On a database that still has
-- them, take them away: the earning triggers, the functions, the ledger and
-- the balance column. Nothing here runs on a fresh install.
drop trigger if exists comments_award_points on public.comments;
drop trigger if exists file_posts_award_remix_points on public.file_posts;
drop function if exists public.award_points_for_comment();
drop function if exists public.award_points_for_remix();
drop function if exists public.award_points(uuid, integer, text, text, uuid);
drop table if exists public.points_events cascade;
alter table public.profiles drop column if exists points;

-- ============================================================================
-- Notifications
-- ============================================================================

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  kind text,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_id_idx on public.notifications (user_id, read);

-- Generic notification payload (event type is `kind`; details go here), so
-- order, payout and report events can use the same table later.
alter table public.notifications add column if not exists data jsonb not null default '{}'::jsonb;

-- ============================================================================
-- RAG knowledge base (Phase 6 uses these; created now since pgvector needs
-- to be enabled anyway, and the shape is settled)
-- ============================================================================

create table if not exists public.kb_documents (
  id uuid primary key default gen_random_uuid(),
  source_type text not null check (source_type in ('philosophy-text', 'community-answer', 'file-post', 'experience-post', 'hub-guide')),
  source_id uuid,
  title text,
  content text not null,
  created_at timestamptz not null default now()
);

-- 768 dimensions: the hub's fixed embedding size (Phase 5). Chosen because
-- it's the native size of common local models (nomic-embed-text) AND a size
-- the big commercial embedders can be asked to produce, so the embedding
-- model can be swapped without altering this column. Each chunk records
-- which model made it (embedding_model) — vectors from different models are
-- not comparable, so a model swap means re-indexing, never mixing.
create table if not exists public.kb_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.kb_documents (id) on delete cascade,
  chunk_index integer not null,
  content text not null,
  embedding vector(768),
  embedding_model text,
  created_at timestamptz not null default now()
);

-- Existing projects created this table at 1536 dimensions in Phase 2 (it has
-- never held data). Bring it to 768 idempotently; a no-op once it matches.
do $$
begin
  if (select atttypmod from pg_attribute
        where attrelid = 'public.kb_chunks'::regclass and attname = 'embedding') <> 768 then
    drop index if exists public.kb_chunks_embedding_idx;
    delete from public.kb_chunks;
    alter table public.kb_chunks alter column embedding type vector(768);
  end if;
end $$;

alter table public.kb_chunks add column if not exists embedding_model text;

-- HNSW rather than IVFFlat: IVFFlat picks its clusters from the rows present
-- when the index is built, so building it on an empty table gives poor
-- recall forever. HNSW has no such training step.
drop index if exists public.kb_chunks_embedding_idx;
create index if not exists kb_chunks_embedding_hnsw_idx on public.kb_chunks
  using hnsw (embedding vector_cosine_ops);
create index if not exists kb_chunks_document_id_idx on public.kb_chunks (document_id);

-- Phase 5 additions to kb_documents: a hash of the indexed text (so unchanged
-- posts are never re-embedded), and a 'hub-guide' source type for the built-in
-- "how the hub works" text.
alter table public.kb_documents add column if not exists content_hash text;
alter table public.kb_documents drop constraint if exists kb_documents_source_type_check;
update public.kb_documents set source_type = source_type where false;
delete from public.kb_documents where source_type = 'admin-answer';
alter table public.kb_documents add constraint kb_documents_source_type_check
  check (source_type in ('philosophy-text', 'community-answer', 'file-post', 'experience-post', 'hub-guide'));
create unique index if not exists kb_documents_source_uniq
  on public.kb_documents (source_type, source_id) where source_id is not null;

-- ============================================================================
-- Row Level Security
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.follows enable row level security;
alter table public.file_posts enable row level security;
alter table public.file_assets enable row level security;
alter table public.experience_posts enable row level security;
alter table public.comments enable row level security;
alter table public.reports enable row level security;
alter table public.post_views enable row level security;
alter table public.notifications enable row level security;
alter table public.kb_documents enable row level security;
alter table public.kb_chunks enable row level security;

-- profiles: readable by everyone (public profile pages); only the owner
-- can update their own row (counters are function/trigger
-- managed, not client-writable — see the column grants below).
drop policy if exists "profiles are publicly readable" on public.profiles;
create policy "profiles are publicly readable" on public.profiles
  for select using (account_status = 'active' or auth.uid() = id or private.is_reviewer(auth.uid()));

drop policy if exists "users can update their own profile" on public.profiles;
create policy "users can update their own profile" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

revoke update (followers_count, following_count, files_count, member_since)
  on public.profiles from authenticated;

-- follows: readable by everyone; only the follower can create/delete their
-- own follow rows.
drop policy if exists "follows are publicly readable" on public.follows;
create policy "follows are publicly readable" on public.follows for select using (true);

drop policy if exists "users manage their own follows" on public.follows;
create policy "users manage their own follows" on public.follows
  for all using (auth.uid() = follower_id) with check (auth.uid() = follower_id);

-- File Board: browsing is always free (even logged-out/anon), per the
-- access model. Writes require auth; only the author may
-- update/delete their own posts.
drop policy if exists "file posts are publicly readable" on public.file_posts;
create policy "file posts are publicly readable" on public.file_posts
  for select using (deleted_at is null and private.author_is_active(author_id));

-- Reviewers also see content of suspended accounts (hidden from everyone
-- else); the trash stays Creator-only through list_trash().
drop policy if exists "reviewers see hidden members' files" on public.file_posts;
create policy "reviewers see hidden members' files" on public.file_posts
  for select using (deleted_at is null and private.reviewer_can(auth.uid(), 'file', 'view'));

drop policy if exists "signed-in users can post files" on public.file_posts;
create policy "signed-in users can post files" on public.file_posts
  for insert with check (auth.uid() = author_id and private.can_participate(auth.uid()));

-- Reviewers never edit or hard-delete members' posts directly: they act
-- through soft_delete_item() (trash, reason, log), so only authors appear here.
drop policy if exists "authors and admins can update file posts" on public.file_posts;
drop policy if exists "authors can update file posts" on public.file_posts;
create policy "authors can update file posts" on public.file_posts
  for update using (auth.uid() = author_id);

drop policy if exists "authors and admins can delete file posts" on public.file_posts;
drop policy if exists "authors can delete file posts" on public.file_posts;
create policy "authors can delete file posts" on public.file_posts
  for delete using (auth.uid() = author_id);

-- Per project memory: "flagged files get quarantined automatically, never
-- shown publicly." Only clean assets are visible to everyone; the
-- uploader can still see their own pending/flagged assets (so they get
-- feedback on what happened), and reviewers can see everything for moderation.
-- (The read policy for file_assets is set further down, with AOE-SEC-21.)

drop policy if exists "post authors manage their file assets" on public.file_assets;
create policy "post authors manage their file assets" on public.file_assets
  for all using (
    exists (select 1 from public.file_posts where id = file_post_id and author_id = auth.uid())
  ) with check (
    exists (select 1 from public.file_posts where id = file_post_id and author_id = auth.uid())
    and private.can_participate(auth.uid())
  );

-- Experience Board: same public-read / authed-write shape. The
-- announcement_author_must_be_creator trigger (above) is the real guard on
-- is_announcement; this policy just gates writes to signed-in users.
drop policy if exists "experience posts are publicly readable" on public.experience_posts;
create policy "experience posts are publicly readable" on public.experience_posts
  for select using (deleted_at is null and private.author_is_active(author_id));

drop policy if exists "reviewers see hidden members' posts" on public.experience_posts;
create policy "reviewers see hidden members' posts" on public.experience_posts
  for select using (deleted_at is null and private.reviewer_can(auth.uid(), 'post', 'view'));

drop policy if exists "signed-in users can post experiences" on public.experience_posts;
create policy "signed-in users can post experiences" on public.experience_posts
  for insert with check (auth.uid() = author_id and private.can_participate(auth.uid()));

drop policy if exists "authors and admins can update experience posts" on public.experience_posts;
drop policy if exists "authors can update experience posts" on public.experience_posts;
create policy "authors can update experience posts" on public.experience_posts
  for update using (auth.uid() = author_id);

drop policy if exists "authors and admins can delete experience posts" on public.experience_posts;
drop policy if exists "authors can delete experience posts" on public.experience_posts;
create policy "authors can delete experience posts" on public.experience_posts
  for delete using (auth.uid() = author_id);

-- Comments: everything on the hub is public (Groups, the only private space,
-- was removed), so comments on files and posts are readable by everyone.
drop policy if exists "comments are readable per parent visibility" on public.comments;
drop policy if exists "comments are publicly readable" on public.comments;
create policy "comments are publicly readable" on public.comments
  for select using (deleted_at is null and private.author_is_active(author_id));

drop policy if exists "reviewers see hidden members' comments" on public.comments;
create policy "reviewers see hidden members' comments" on public.comments
  for select using (deleted_at is null and private.reviewer_can(auth.uid(), 'comment', 'view'));

drop policy if exists "signed-in users can comment" on public.comments;
create policy "signed-in users can comment" on public.comments
  for insert with check (
    auth.uid() = author_id
    and parent_type in ('file', 'experience-post')
    and private.can_participate(auth.uid())
  );

drop policy if exists "authors and admins can delete comments" on public.comments;
drop policy if exists "authors can delete comments" on public.comments;
create policy "authors can delete comments" on public.comments
  for delete using (auth.uid() = author_id);

-- Nothing calls these any more (the comment policies above were the last
-- users), so they can finally go. Must stay below those policies.
drop function if exists public.is_group_member(uuid, uuid);
drop function if exists public.group_member_count(uuid);

-- Reports: anyone signed in can file one; reviewers read them per the
-- permission table (see below).
drop policy if exists "signed-in users can file reports" on public.reports;
create policy "signed-in users can file reports" on public.reports
  for insert with check (auth.uid() = reported_by);

-- Who sees which reports comes from the permission table: Watchers and the
-- Creator see post, comment and file reports; Deacons post and comment
-- reports; account reports go to the Creator. Settling a report goes through
-- dismiss_report() / soft_delete_item(), so there is no update policy.
drop policy if exists "admins manage reports" on public.reports;
drop policy if exists "reviewers read reports in their scope" on public.reports;
create policy "reviewers read reports in their scope" on public.reports
  for select using (private.reviewer_can(auth.uid(), private.report_kind(target_type), 'view'));

drop policy if exists "admins update reports" on public.reports;

-- post_views: written only via record_view() (SECURITY DEFINER). No
-- client-facing policies needed at all.

-- notifications: strictly private to the recipient.
drop policy if exists "users see their own notifications" on public.notifications;
create policy "users see their own notifications" on public.notifications
  for select using (auth.uid() = user_id);

drop policy if exists "users can mark their notifications read" on public.notifications;
create policy "users can mark their notifications read" on public.notifications
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- kb_documents / kb_chunks: no client policies at all — the RAG pipeline
-- (Phase 6) reads/writes these with the service role key from a trusted
-- server context only, never from the browser.

-- ============================================================================
-- Phase 5 — RAG AI
-- ============================================================================

-- Vault: Supabase's built-in encrypted secret storage. Member-supplied AI
-- API keys live here, never in a plain column (see set_my_ai_key below).
create extension if not exists supabase_vault;

-- ---- Keep the knowledge base in step with the boards ----------------------

-- When a post is deleted (by its author, a reviewer, or a cascade from a
-- banned/deleted account) its knowledge-base copy must disappear with it, so
-- the AI can never quote content that has been removed. kb_documents has no
-- client policies, hence SECURITY DEFINER.
create or replace function public.remove_kb_document_for_deleted_post()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents
   where source_id = old.id
     and source_type = case tg_table_name when 'file_posts' then 'file-post' else 'experience-post' end;
  return old;
end;
$$;

drop trigger if exists file_posts_remove_kb on public.file_posts;
create trigger file_posts_remove_kb after delete on public.file_posts
  for each row execute function public.remove_kb_document_for_deleted_post();

drop trigger if exists experience_posts_remove_kb on public.experience_posts;
create trigger experience_posts_remove_kb after delete on public.experience_posts
  for each row execute function public.remove_kb_document_for_deleted_post();

-- ---- Similarity search -----------------------------------------------------

-- Only chunks made by the CURRENT embedding model are searchable (vectors
-- from different models aren't comparable). Callable by the server with the
-- service role only — the chat route is the sole caller.
create or replace function public.match_kb_chunks(
  query_embedding vector(768),
  match_count integer,
  p_model text
)
returns table (
  chunk_id uuid,
  document_id uuid,
  source_type text,
  source_id uuid,
  title text,
  content text,
  similarity double precision
)
language sql
stable
set search_path = public
as $$
  select c.id, c.document_id, d.source_type, d.source_id, d.title, c.content,
         1 - (c.embedding <=> query_embedding) as similarity
  from public.kb_chunks c
  join public.kb_documents d on d.id = c.document_id
  where c.embedding_model = p_model and c.embedding is not null
    -- Never a passage whose post or comment was trashed, or whose author is no longer
    -- active, even before the next index run removes it (AOE-SEC-08).
    and case d.source_type
      when 'file-post' then exists (select 1 from public.file_posts f
                                     where f.id = d.source_id and f.deleted_at is null and private.author_is_active(f.author_id))
      when 'experience-post' then exists (select 1 from public.experience_posts e
                                     where e.id = d.source_id and e.deleted_at is null and private.author_is_active(e.author_id))
      when 'community-answer' then exists (select 1 from public.comments cm
                                     where cm.id = d.source_id and cm.deleted_at is null and private.author_is_active(cm.author_id))
      else true
    end
  order by c.embedding <=> query_embedding
  limit least(greatest(match_count, 1), 20);
$$;

revoke execute on function public.match_kb_chunks(vector, integer, text) from public, anon, authenticated;
grant execute on function public.match_kb_chunks(vector, integer, text) to service_role;

-- ---- Free-AI-key help (editable data; the steps change often) --------------
-- One row per service we point members to, per region. The Creator edits the
-- text in the Hub tab; nothing here is hard-coded in the app. Seeded once
-- ("do nothing" on conflict), so re-running this file never undoes an edit.
-- Steps for Alibaba, Zhipu and SiliconFlow follow their own documentation as
-- read on 2026-10-16; Google's and Groq's come from Google's general key
-- instructions and third-party guides and must be re-checked before launch.
create table if not exists public.ai_key_help (
  provider_id text primary key,
  region text not null check (region in ('china', 'world')),
  title text not null,
  steps text[] not null default '{}',
  note text,
  link_url text,
  sort_order integer not null default 0,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.ai_key_help (provider_id, region, title, steps, note, link_url, sort_order) values
  ('qwen-cn', 'china', 'Qwen (Alibaba Cloud Model Studio, mainland China)',
   array['Open Alibaba Cloud Model Studio (also called Bailian) and sign up or log in.',
         'Turn on Model Studio and agree to its terms. New accounts may get a free starting amount; check the console.',
         'Open the API Key page, choose your region in the top-right corner, and press Create API Key. A key only works in the region it was made in: if you chose mainland China pick "Qwen (mainland China)" here, if you chose the international region pick "Qwen (international)".',
         'Copy the key straight away (it cannot be shown again) and paste it in the box here.'],
   'The free starting amount lasts a limited time. When it runs out the service asks you to verify your identity and add funds before it continues.',
   'https://bailian.console.aliyun.com/', 10),
  ('qwen-intl', 'china', 'Qwen (Alibaba Cloud Model Studio, international / Singapore)',
   array['Open Alibaba Cloud (alibabacloud.com), press Sign Up at the top right (or Log In), register with your email and follow the verification steps, then sign in.',
         'Open your Account Information page and fill in what it asks for.',
         'Open Alibaba Cloud Model Studio and, in the top-right corner, make sure the region says Singapore. Do not choose Beijing or Virginia: the free quota only applies to Singapore.',
         'If a service agreement appears, read it, tick the box and accept it. Your free quota is added automatically; you do not need to buy or claim anything.',
         'Open the API Key page and press Create API Key. Choose Default Workspace, type a description such as "My Qwen key", set Permissions to All, and press OK.',
         'Press Copy in the success window and save the key somewhere private before you close it: it cannot be shown in full again. It looks like sk-ws-… (the window also shows an API Host address; the hub already knows the right one).',
         'Before you use the key, open Free Quota settings, stay on the Free Quota tab, press "Free Quota Only Batch Operation", choose Batch Enable, press "Enable for All Models" and confirm. This makes the models stop answering when the free quota runs out instead of charging you. It can take a little while to apply.',
         'Back here, pick "Qwen (international)" and paste the key in the box.'],
   'Written from Clara''s instructions (2026-10-17). Turn on "Free Quota Only" before using the key, otherwise usage after the free quota can be charged. Pick "Qwen (international)" here, because this key was made in the Singapore region.',
   'https://modelstudio.console.alibabacloud.com/ap-southeast-1', 11),
  ('zhipu', 'china', 'Zhipu GLM (bigmodel.cn)',
   array['Open open.bigmodel.cn and press register / log in.',
         'After logging in, open your personal center and the API Keys page.',
         'Create a new API key.',
         'Copy it and paste it in the box here.'],
   'Check Zhipu''s model page for which models are free and what the limits are; they change.',
   'https://open.bigmodel.cn/', 20),
  ('siliconflow', 'china', 'SiliconFlow',
   array['Open SiliconFlow and sign in with your phone number or email.',
         'In the console open the API keys page and press the new-key button.',
         'Copy the key and paste it in the box here.'],
   'Check SiliconFlow''s model list for which models are free and whether new accounts get credit.',
   'https://cloud.siliconflow.cn/', 30),
  ('google', 'world', 'Google AI Studio',
   array['Search "aistudio.google.com", open Google AI Studio and sign in with the Google account you want to use.',
         'On the left side, near the bottom just above your profile, there are four small buttons. Press the fourth one, the one with a key picture. It opens the API keys area.',
         'If you are signed in, a key may already have been made for you. Press "Copy API key" and paste it in the box here.',
         'Or make your own: press "Create API key" at the top right, give it a name, choose a project, press create, then copy it and paste it in the box here.'],
   'Written from Clara''s own walk-through on a Mac with Chrome (2026-10-17); other browsers may look a little different. Google AI Studio is not available in some places, including mainland China. The free plan has daily limits, and Google may use what you send it on the free plan, so avoid sharing private details.',
   'https://aistudio.google.com/apikey', 10),
  ('groq', 'world', 'Groq (GroqCloud)',
   array['Search "console.groq.com" (or "groq free api key" and open "API keys - GroqCloud") and sign in with your email.',
         'At the top right you will see your profile, Settings, Docs, Dashboard, API keys and Playground. Press "API keys".',
         'Press "Create API key" at the top right and give it a name. You can also set when it expires: never, or any date that suits you.',
         'A short Cloudflare check runs, then the create button appears. Press it, and the key is shown.',
         'Copy the key straight away and save it somewhere: it is shown only once. Paste it in the box here.'],
   'Written from Clara''s own walk-through on a Mac with Chrome (2026-10-17). The free plan has daily limits, so heavy use can run out.',
   'https://console.groq.com/keys', 20)
on conflict (provider_id) do nothing;

alter table public.ai_key_help enable row level security;
drop policy if exists "key help is public" on public.ai_key_help;
create policy "key help is public" on public.ai_key_help for select using (active);

-- Creator only: edit one entry (steps, note, on/off).
create or replace function public.set_ai_key_help(p_provider_id text, p_steps text[], p_note text, p_active boolean)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_steps is null or array_length(p_steps, 1) is null or array_length(p_steps, 1) > 12 then raise exception 'Give between 1 and 12 steps.'; end if;
  update public.ai_key_help
     set steps = p_steps, note = nullif(btrim(coalesce(p_note, '')), ''), active = coalesce(p_active, active), updated_at = now()
   where provider_id = p_provider_id;
  if not found then raise exception 'Unknown service.'; end if;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'ai_key_help:' || p_provider_id));
end;
$$;

-- Creator only: read every entry including switched-off ones.
create or replace function public.list_ai_key_help()
returns setof public.ai_key_help
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  return query select * from public.ai_key_help order by region, sort_order;
end;
$$;

-- ---- Which embedding model has indexed which document -----------------------
-- A model name, not a single flag, so two models can be maintained side by
-- side while the library is re-embedded ("re-embed, verify, cut over, clean
-- up" — never an instant swap). Chunks carry the model that made them;
-- the live model is chosen in hub_settings (embedding_model_live) and only
-- chunks from it are searched. A document with a row here for a model has
-- EVERY chunk embedded for that model.
create table if not exists public.kb_document_models (
  document_id uuid not null references public.kb_documents (id) on delete cascade,
  model text not null,
  completed_at timestamptz not null default now(),
  primary key (document_id, model)
);
alter table public.kb_document_models enable row level security;

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kb_documents' and column_name = 'indexed_model') then
    execute 'insert into public.kb_document_models (document_id, model) select id, indexed_model from public.kb_documents where indexed_model is not null on conflict do nothing';
    execute 'alter table public.kb_documents drop column indexed_model';
  end if;
end $$;

create or replace function public.kb_pending_documents(p_model text, p_limit integer default 1)
returns table (id uuid, title text, content text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  select d.id, d.title, d.content
    from public.kb_documents d
   where not exists (select 1 from public.kb_document_models m where m.document_id = d.id and m.model = p_model)
   order by d.created_at, d.id
   limit greatest(p_limit, 1);
end;
$$;
revoke execute on function public.kb_pending_documents(text, integer) from public, anon, authenticated;
grant execute on function public.kb_pending_documents(text, integer) to service_role;

create or replace function public.kb_pending_count(p_model text)
returns integer
language sql
security definer
stable
set search_path = public
as $$
  select count(*)::integer from public.kb_documents d
   where not exists (select 1 from public.kb_document_models m where m.document_id = d.id and m.model = p_model);
$$;
revoke execute on function public.kb_pending_count(text) from public, anon, authenticated;
grant execute on function public.kb_pending_count(text) to service_role;

-- Deletes the AI's data made by any model NOT in the keep list (the "clean
-- up" step, run only after a cut-over has been checked). Returns chunks removed.
create or replace function public.kb_cleanup_models(p_keep text[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n integer;
begin
  perform private.require_server();
  -- An empty list would wipe the AI's whole index (AOE-SEC-07).
  if p_keep is null or cardinality(p_keep) = 0 then
    raise exception 'kb_cleanup_models needs at least one model to keep.';
  end if;
  delete from public.kb_chunks where embedding_model is null or embedding_model <> all (p_keep);
  get diagnostics v_n = row_count;
  delete from public.kb_document_models where model <> all (p_keep);
  return v_n;
end;
$$;
revoke execute on function public.kb_cleanup_models(text[]) from public, anon, authenticated;
grant execute on function public.kb_cleanup_models(text[]) to service_role;

-- Which of the hub's AI providers is resting after hitting a limit, so the
-- answer/translation AI can fall back (Gemini first, then Groq) and return.
create table if not exists public.ai_provider_state (
  provider text primary key,
  rested_until timestamptz,
  strikes integer not null default 0,
  last_error text,
  last_ok_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.ai_provider_state enable row level security;

-- ============================================================================
-- Translation (Step 6a). Three written languages (English, Simplified and
-- Traditional Chinese) live in the app's files. Every other language is added
-- by AI and kept here; posts, comments and notices are translated on demand
-- and remembered so the same text is never translated twice.
-- All of these are reached only by the server (service role).
-- ============================================================================

create table if not exists public.ui_languages (
  code text primary key check (code ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  english_name text not null,
  native_name text not null,
  status text not null default 'building' check (status in ('building', 'ready', 'failed')),
  done_keys integer not null default 0,
  total_keys integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid
);
alter table public.ui_languages enable row level security;

create table if not exists public.ui_strings (
  lang text not null references public.ui_languages (code) on delete cascade,
  key text not null,
  value text not null,
  primary key (lang, key)
);
alter table public.ui_strings enable row level security;

-- Failed checks per interface string of an AI-added language, so a key is retried
-- a limited number of times (3) and then left in English (the mending step).
create table if not exists public.ui_string_tries (
  lang text not null references public.ui_languages (code) on delete cascade,
  key text not null,
  tries integer not null default 0,
  last_try timestamptz not null default now(),
  primary key (lang, key)
);
alter table public.ui_string_tries enable row level security;

-- Rest period for a language whose AI answers keep being unusable: after 3 unusable
-- answers in a row the mending step leaves that language alone for 30 minutes.
create table if not exists public.ui_fill_rest (
  lang text primary key references public.ui_languages (code) on delete cascade,
  bad_runs integer not null default 0,
  rest_until timestamptz
);
alter table public.ui_fill_rest enable row level security;

-- One row per translated field of a post, comment, notice or notification.
-- source_hash changes when the author edits the text, which makes the row
-- stale. translated is NULL when the text is already in the target language.
create table if not exists public.content_translations (
  item_type text not null check (item_type in ('experience-post', 'file', 'comment', 'notice', 'notification')),
  item_id text not null,
  field text not null,
  target_lang text not null,
  source_hash text not null,
  source_lang text,
  translated text,
  method text not null check (method in ('opencc', 'ai', 'same')),
  created_at timestamptz not null default now(),
  primary key (item_type, item_id, field, target_lang)
);
alter table public.content_translations enable row level security;

-- Daily counters behind the translation caps. kind: 'content' (posts etc.),
-- 'ui' (interface strings of a new language), 'language' (languages added).
create table if not exists public.translation_usage (
  day date not null,
  kind text not null,
  used integer not null default 0,
  primary key (day, kind)
);
alter table public.translation_usage enable row level security;

-- Takes p_n units from today's allowance for p_kind. Returns false (and takes
-- nothing) if that would go over p_cap. Atomic, so parallel requests cannot
-- jointly overspend.
create or replace function public.take_translation_budget(p_kind text, p_n integer, p_cap integer)
returns boolean
language plpgsql
volatile
set search_path = public
as $$
declare
  v_used integer;
begin
  insert into public.translation_usage (day, kind, used) values (current_date, p_kind, 0)
  on conflict (day, kind) do nothing;
  update public.translation_usage set used = used + p_n
   where day = current_date and kind = p_kind and used + p_n <= p_cap
  returning used into v_used;
  return v_used is not null;
end;
$$;

-- Gives back unused units (a request that failed after taking them).
create or replace function public.refund_translation_budget(p_kind text, p_n integer)
returns void
language sql
volatile
set search_path = public
as $$
  update public.translation_usage set used = greatest(0, used - p_n) where day = current_date and kind = p_kind;
$$;

-- Adds one failed check to each key in one statement (parallel calls cannot lose a count).
create or replace function public.bump_ui_string_tries(p_lang text, p_keys text[])
returns void
language sql
volatile
set search_path = public
as $$
  insert into public.ui_string_tries (lang, key, tries, last_try)
  select p_lang, k, 1, now() from unnest(p_keys) as k
  on conflict (lang, key) do update set tries = public.ui_string_tries.tries + 1, last_try = now();
$$;

-- Notes whether the AI's answer for a language was usable. Three unusable answers in a
-- row start a 30 minute rest; a usable answer clears the count. Atomic.
create or replace function public.note_ui_fill_outcome(p_lang text, p_usable boolean)
returns void
language sql
volatile
set search_path = public
as $$
  insert into public.ui_fill_rest (lang, bad_runs, rest_until)
  values (p_lang, case when p_usable then 0 else 1 end, null)
  on conflict (lang) do update set
    bad_runs = case when p_usable then 0
                    when public.ui_fill_rest.bad_runs + 1 >= 3 then 0
                    else public.ui_fill_rest.bad_runs + 1 end,
    rest_until = case when p_usable then null
                      when public.ui_fill_rest.bad_runs + 1 >= 3 then now() + interval '30 minutes'
                      else public.ui_fill_rest.rest_until end;
$$;

revoke all on function public.bump_ui_string_tries(text, text[]) from public, anon, authenticated;
revoke all on function public.note_ui_fill_outcome(text, boolean) from public, anon, authenticated;

-- A translation is deleted together with the text it translates (promised in
-- the Terms and Privacy Policy). Notices are keyed "<kind>:<item id>".
create or replace function private.drop_translations()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  if tg_argv[0] = 'notice' then
    v_id := old.item_kind || ':' || old.item_id::text;
  else
    v_id := old.id::text;
  end if;
  delete from public.content_translations where item_type = tg_argv[0] and item_id = v_id;
  return old;
end;
$$;

drop trigger if exists drop_translations_experience on public.experience_posts;
create trigger drop_translations_experience after delete on public.experience_posts
  for each row execute function private.drop_translations('experience-post');
drop trigger if exists drop_translations_file on public.file_posts;
create trigger drop_translations_file after delete on public.file_posts
  for each row execute function private.drop_translations('file');
drop trigger if exists drop_translations_comment on public.comments;
create trigger drop_translations_comment after delete on public.comments
  for each row execute function private.drop_translations('comment');
drop trigger if exists drop_translations_notification on public.notifications;
create trigger drop_translations_notification after delete on public.notifications
  for each row execute function private.drop_translations('notification');
drop trigger if exists drop_translations_notice on public.item_notices;
create trigger drop_translations_notice after delete on public.item_notices
  for each row execute function private.drop_translations('notice');

insert into public.hub_settings (key, value) values
  ('translation_daily_cap', '2000'::jsonb),
  ('new_language_daily_cap', '3'::jsonb),
  ('max_ai_languages', '30'::jsonb),
  ('ui_fill_daily_cap', '60'::jsonb)
on conflict (key) do nothing;

-- ---- Questions: "I don't know" posts a question to the Experience Board ----
-- (Replaces the admin inbox, chat5/6.) A question is an ordinary Experience
-- Board post in the "question" category. Current Verified members and
-- Answerers are told a question needs an answer; the asker is told about
-- every comment. Only answers from a current Answerer or Verified member
-- feed the AI (see the indexer), and they leave the AI's data the moment they
-- are deleted, hidden or no longer eligible.

-- The old admin inbox and everything that served it.
do $$
begin
  -- Only when the old table is still there (a database from before this
  -- change). Written with EXECUTE so nothing here names the table until it is
  -- known to exist; dropping the table also drops its triggers and policies.
  if to_regclass('public.admin_questions') is not null then
    execute 'drop table public.admin_questions cascade';
  end if;
end $$;
drop function if exists public.limit_open_admin_questions();
drop function if exists public.remove_kb_document_for_deleted_question();
drop function if exists public.retract_admin_answer(uuid);
drop function if exists public.answer_admin_question(uuid, text);
delete from public.kb_documents where source_type = 'admin-answer';

alter table public.experience_posts drop constraint if exists experience_posts_category_check;
alter table public.experience_posts add constraint experience_posts_category_check
  check (category in ('philosophy', 'starting-out', 'milestones', 'struggles', 'curriculum-reviews', 'reflections', 'just-sharing', 'question'));

create or replace function private.limit_daily_questions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select count(*) from public.experience_posts
       where author_id = new.author_id and category = 'question' and created_at > now() - interval '1 day') >= 5 then
    raise exception 'You can post up to 5 questions a day. Please try again tomorrow.';
  end if;
  return new;
end;
$$;

drop trigger if exists experience_posts_question_limit on public.experience_posts;
create trigger experience_posts_question_limit before insert on public.experience_posts
  for each row when (new.category = 'question') execute function private.limit_daily_questions();

create or replace function private.notify_question_asked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id,
         'A question needs an answer: "' || left(coalesce(nullif(new.title, ''), new.body), 120) || '"',
         'question-asked', jsonb_build_object('post_id', new.id)
    from public.user_roles r
    join public.profiles p on p.id = r.user_id and p.account_status = 'active'
   where r.role in ('answerer', 'verified') and r.user_id <> new.author_id;
  return new;
end;
$$;

drop trigger if exists experience_posts_question_notify on public.experience_posts;
create trigger experience_posts_question_notify after insert on public.experience_posts
  for each row when (new.category = 'question') execute function private.notify_question_asked();

create or replace function private.notify_question_answered()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_asker uuid;
  v_category text;
begin
  -- A reply to a comment is part of a conversation, not a new answer.
  if new.parent_comment_id is not null then return new; end if;
  if new.parent_type <> 'experience-post' then return new; end if;
  select author_id, category into v_asker, v_category from public.experience_posts where id = new.parent_id;
  if v_category = 'question' and v_asker is not null and v_asker <> new.author_id then
    insert into public.notifications (user_id, body, kind, data)
    values (v_asker, 'Someone answered your question.', 'question-answered',
            jsonb_build_object('post_id', new.parent_id, 'comment_id', new.id));
  end if;
  return new;
end;
$$;

drop trigger if exists comments_question_answered on public.comments;
create trigger comments_question_answered after insert on public.comments
  for each row execute function private.notify_question_answered();

-- ---- Replies to comments ----
-- A reply is a comment whose parent_comment_id points at another comment. One
-- level only: the parent must be a top-level comment on the SAME post or file,
-- and not deleted. Who may reply is decided by the same insert policy as for
-- comments (signed in, active, not restricted), so a member who cannot comment
-- cannot reply either.
create or replace function private.check_comment_reply()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p record;
begin
  if new.parent_comment_id is null then return new; end if;
  select parent_type, parent_id, parent_comment_id, deleted_at, type into p
    from public.comments where id = new.parent_comment_id;
  if not found or p.deleted_at is not null
     or p.parent_type <> new.parent_type or p.parent_id <> new.parent_id
     or p.parent_comment_id is not null then
    raise exception 'You can only reply to a comment on this post.';
  end if;
  new.type := p.type;
  return new;
end;
$$;

drop trigger if exists comments_check_reply on public.comments;
create trigger comments_check_reply before insert on public.comments
  for each row execute function private.check_comment_reply();

-- The writer of a comment is told when someone replies to it.
create or replace function private.notify_comment_reply()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  if new.parent_comment_id is null then return new; end if;
  select author_id into v_owner from public.comments where id = new.parent_comment_id;
  if v_owner is not null and v_owner <> new.author_id and private.author_is_active(v_owner) then
    insert into public.notifications (user_id, body, kind, data)
    values (v_owner, 'Someone replied to your comment.', 'comment-reply',
            jsonb_build_object('post_type', new.parent_type, 'post_id', new.parent_id, 'comment_id', new.id));
  end if;
  return new;
end;
$$;

drop trigger if exists comments_reply_notify on public.comments;
create trigger comments_reply_notify after insert on public.comments
  for each row execute function private.notify_comment_reply();

-- The AI must never quote a community answer that has been deleted, hidden or
-- is no longer eligible. These remove its copy straight away; the indexer
-- also rebuilds the set from the current state on every run.
create or replace function private.drop_kb_for_comment(p_comment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents where source_type = 'community-answer' and source_id = p_comment_id;
end;
$$;

create or replace function private.drop_kb_answers_by(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents
   where source_type = 'community-answer'
     and source_id in (select id from public.comments where author_id = p_user);
end;
$$;

create or replace function private.drop_kb_answers_on_post(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents
   where source_type = 'community-answer'
     and source_id in (select id from public.comments where parent_type = 'experience-post' and parent_id = p_post_id);
end;
$$;

create or replace function private.comment_deleted_remove_kb()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.drop_kb_for_comment(old.id);
  return old;
end;
$$;

-- Comments point at their post by id only (no foreign key, because a comment
-- can sit on either board), so deleting a post must remove its comments
-- itself — which also fires the trigger above for each answer.
create or replace function private.delete_comments_of_post()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.comments
   where parent_id = old.id
     and parent_type = case tg_table_name when 'file_posts' then 'file' else 'experience-post' end;
  return old;
end;
$$;

drop trigger if exists experience_posts_delete_comments on public.experience_posts;
create trigger experience_posts_delete_comments after delete on public.experience_posts
  for each row execute function private.delete_comments_of_post();
drop trigger if exists file_posts_delete_comments on public.file_posts;
create trigger file_posts_delete_comments after delete on public.file_posts
  for each row execute function private.delete_comments_of_post();

drop trigger if exists comments_remove_kb on public.comments;
create trigger comments_remove_kb after delete on public.comments
  for each row execute function private.comment_deleted_remove_kb();

-- ---- Bring-your-own AI key -------------------------------------------------

-- The key itself is in Vault; this table only remembers which provider/model
-- and which Vault secret. The browser can read its own row (never the key).
create table if not exists public.user_ai_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  provider text not null check (provider in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow')),
  model text not null check (char_length(model) between 1 and 100),
  vault_secret_id uuid not null,
  updated_at timestamptz not null default now()
);

alter table public.user_ai_settings drop constraint if exists user_ai_settings_provider_check;
alter table public.user_ai_settings add constraint user_ai_settings_provider_check
  check (provider in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow'));

alter table public.user_ai_settings enable row level security;

drop policy if exists "members read their own ai settings" on public.user_ai_settings;
create policy "members read their own ai settings" on public.user_ai_settings
  for select using (auth.uid() = user_id);

-- Whenever a settings row goes away (member removes their key, or their
-- account is deleted and the row cascades) the encrypted secret goes too.
create or replace function public.delete_vault_secret_for_ai_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from vault.secrets where id = old.vault_secret_id;
  return old;
end;
$$;

drop trigger if exists user_ai_settings_delete_secret on public.user_ai_settings;
create trigger user_ai_settings_delete_secret after delete on public.user_ai_settings
  for each row execute function public.delete_vault_secret_for_ai_settings();

create or replace function public.set_my_ai_key(p_provider text, p_model text, p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing uuid;
  v_secret uuid;
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if p_provider not in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow') then raise exception 'Unsupported provider.'; end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/-]{1,100}$' then raise exception 'Invalid model name.'; end if;
  if p_key is null or char_length(p_key) not between 8 and 512 then raise exception 'Invalid key.'; end if;

  select vault_secret_id into v_existing from public.user_ai_settings where user_id = v_uid;
  if v_existing is not null then
    perform vault.update_secret(v_existing, p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
    v_secret := v_existing;
  else
    v_secret := vault.create_secret(p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
  end if;

  insert into public.user_ai_settings (user_id, provider, model, vault_secret_id)
  values (v_uid, p_provider, p_model, v_secret)
  on conflict (user_id) do update
    set provider = excluded.provider, model = excluded.model,
        vault_secret_id = excluded.vault_secret_id, updated_at = now();
end;
$$;

create or replace function public.remove_my_ai_key()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.user_ai_settings where user_id = auth.uid();
$$;

-- Server-only: hands the decrypted key to the chat route for one request.
-- Not callable by browsers under any role except the service role.
create or replace function public.get_user_ai_key(p_user_id uuid)
returns table (provider text, model text, api_key text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  select s.provider, s.model, v.decrypted_secret
  from public.user_ai_settings s
  join vault.decrypted_secrets v on v.id = s.vault_secret_id
  where s.user_id = p_user_id;
end;
$$;
revoke execute on function public.get_user_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.get_user_ai_key(uuid) to service_role;

revoke execute on function public.set_my_ai_key(text, text, text) from public, anon;
grant execute on function public.set_my_ai_key(text, text, text) to authenticated;
revoke execute on function public.remove_my_ai_key() from public, anon;
grant execute on function public.remove_my_ai_key() to authenticated;
revoke execute on function public.get_user_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.get_user_ai_key(uuid) to service_role;

-- ============================================================================
-- The hub's own AI key pool (Step 7). The Creator adds keys for the hub's
-- answer, translation and search AI in the Creator panel; they are stored
-- encrypted in Supabase Vault, exactly like members' own keys, and can never
-- be shown again — only a label and the last four characters. Keys in the
-- server's settings file keep working alongside these.
-- ============================================================================
create table if not exists public.hub_ai_keys (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('google', 'groq', 'qwen-intl', 'qwen-cn')),
  label text not null check (char_length(label) between 1 and 60),
  hint text not null,
  key_hash text not null unique,
  vault_secret_id uuid not null,
  active boolean not null default true,
  sort_order integer generated always as identity,
  created_at timestamptz not null default now(),
  created_by uuid,
  last_check_at timestamptz,
  last_check_ok boolean,
  last_check_note text
);
alter table public.hub_ai_keys enable row level security;

create or replace function public.delete_vault_secret_for_hub_key()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from vault.secrets where id = old.vault_secret_id;
  return old;
end;
$$;

drop trigger if exists hub_ai_keys_delete_secret on public.hub_ai_keys;
create trigger hub_ai_keys_delete_secret after delete on public.hub_ai_keys
  for each row execute function public.delete_vault_secret_for_hub_key();

create or replace function public.add_hub_ai_key(p_provider text, p_label text, p_key text)
returns uuid
language plpgsql
security definer
volatile
set search_path = public, extensions
as $$
declare
  v_id uuid := gen_random_uuid();
  v_secret uuid;
  v_hash text;
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_provider not in ('google', 'groq', 'qwen-intl', 'qwen-cn') then raise exception 'Unsupported service.'; end if;
  if p_label is null or char_length(btrim(p_label)) not between 1 and 60 then raise exception 'Give the key a short name (up to 60 characters).'; end if;
  if p_key is null or char_length(p_key) not between 8 and 512 or p_key !~ '^[A-Za-z0-9._~+/=-]+$' then raise exception 'That does not look like an API key.'; end if;
  v_hash := encode(digest(p_key, 'sha256'), 'hex');
  if exists (select 1 from public.hub_ai_keys where key_hash = v_hash) then raise exception 'That key is already in the pool.'; end if;
  v_secret := vault.create_secret(p_key, 'hub_ai_key_' || v_id::text, 'AOEhub hub AI key');
  insert into public.hub_ai_keys (id, provider, label, hint, key_hash, vault_secret_id, created_by)
  values (v_id, p_provider, btrim(p_label), right(p_key, 4), v_hash, v_secret, auth.uid());
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'hub_ai_key_added', 'provider', p_provider, 'label', btrim(p_label)));
  return v_id;
end;
$$;

create or replace function public.set_hub_ai_key_active(p_id uuid, p_active boolean)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  update public.hub_ai_keys set active = coalesce(p_active, active) where id = p_id;
  if not found then raise exception 'No such key.'; end if;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'hub_ai_key_active', 'id', p_id, 'active', p_active));
end;
$$;

create or replace function public.remove_hub_ai_key(p_id uuid)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  delete from public.hub_ai_keys where id = p_id;
  if not found then raise exception 'No such key.'; end if;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'hub_ai_key_removed', 'id', p_id));
end;
$$;

-- Creator panel list: never includes the key itself.
create or replace function public.list_hub_ai_keys()
returns table (id uuid, provider text, label text, hint text, active boolean, created_at timestamptz,
               last_check_at timestamptz, last_check_ok boolean, last_check_note text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  return query
    select k.id, k.provider, k.label, k.hint, k.active, k.created_at, k.last_check_at, k.last_check_ok, k.last_check_note
      from public.hub_ai_keys k order by k.sort_order;
end;
$$;

-- Server only (service role): the decrypted keys the AI code uses, active ones
-- first in the order they were added; and the result of a test.
create or replace function public.hub_ai_key_secrets(p_only_active boolean default true)
returns table (id uuid, provider text, label text, api_key text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  -- Returns the hub's decrypted AI keys: server only, checked here too (AOE-SEC-07).
  perform private.require_server();
  return query
  select k.id, k.provider, k.label, v.decrypted_secret
    from public.hub_ai_keys k
    join vault.decrypted_secrets v on v.id = k.vault_secret_id
   where (not p_only_active or k.active)
   order by k.sort_order;
end;
$$;
revoke execute on function public.hub_ai_key_secrets(boolean) from public, anon, authenticated;
grant execute on function public.hub_ai_key_secrets(boolean) to service_role;

create or replace function public.record_hub_ai_key_check(p_id uuid, p_ok boolean, p_note text)
returns void
language sql
volatile
security definer
set search_path = public
as $$
  update public.hub_ai_keys set last_check_at = now(), last_check_ok = p_ok, last_check_note = left(p_note, 200) where id = p_id;
$$;
revoke execute on function public.record_hub_ai_key_check(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.record_hub_ai_key_check(uuid, boolean, text) to service_role;

-- ============================================================================
-- Moderation actions (chat6: Roles & moderation powers; Trust & safety)
-- Every one of these checks the caller's role on the server, every time,
-- writes the activity log, and tells the affected person privately. None of
-- them announces anything publicly.
-- ============================================================================

-- Delete (to the trash) a file post, experience post or comment.
create or replace function public.soft_delete_item(p_kind text, p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
  v_row jsonb;
  v_reason public.moderation_reasons;
  v_reports uuid[];
  v_report_type text;
  v_label text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'delete') then
    raise exception 'You are not allowed to delete this kind of item.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'delete' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  if p_kind = 'file' then
    select author_id, to_jsonb(t) into v_author, v_row from public.file_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'post' then
    select author_id, to_jsonb(t) into v_author, v_row from public.experience_posts t where id = p_id and deleted_at is null;
  else
    select author_id, to_jsonb(t) into v_author, v_row from public.comments t where id = p_id and deleted_at is null;
  end if;
  if v_row is null then raise exception 'That item does not exist or is already deleted.'; end if;

  -- No self-review: you may see reports about your own item but never act on it.
  if v_author = v_uid then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  if p_kind = 'file' then
    update public.file_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'file-post' and source_id = p_id;
  elsif p_kind = 'post' then
    update public.experience_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'experience-post' and source_id = p_id;
  else
    update public.comments set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
  end if;

  -- Reports about it are settled by this deletion; remember which, so undoing
  -- the deletion can reopen exactly those.
  perform private.clear_pins_for_item(p_kind, p_id);
  if p_kind = 'comment' then perform private.drop_kb_for_comment(p_id); end if;
  if p_kind = 'post' then perform private.drop_kb_answers_on_post(p_id); end if;
  v_report_type := case p_kind when 'file' then 'file' when 'post' then 'experience-post' else 'comment' end;
  select coalesce(array_agg(id), '{}') into v_reports
    from public.reports where target_type = v_report_type and target_id = p_id and status = 'open';
  update public.reports set status = 'resolved' where id = any (v_reports);

  perform private.log_activity(
    v_uid, 'delete', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row)
  );

  v_label := case p_kind when 'file' then 'file' when 'post' then 'post' else 'comment' end;
  insert into public.notifications (user_id, body, kind, data)
  values (
    v_author,
    format('Your %s was removed because it broke our rules: %s.', v_label, v_reason.label),
    'content-removed',
    jsonb_build_object('item_kind', p_kind, 'reason', p_reason)
  );
end;
$$;

-- Settle a report without acting on the content.
create or replace function public.dismiss_report(p_report_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports;
  v_kind text;
  v_author uuid;
  v_reason public.moderation_reasons;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;

  select * into v_report from public.reports where id = p_report_id and status = 'open';
  if not found then raise exception 'That report does not exist or is already settled.'; end if;

  v_kind := private.report_kind(v_report.target_type);
  if not private.reviewer_can(v_uid, v_kind, 'dismiss') then
    raise exception 'You are not allowed to dismiss this kind of report.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'dismiss' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  v_author := private.item_author(v_kind, v_report.target_id);
  if v_author = v_uid then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  update public.reports set status = 'dismissed' where id = p_report_id;

  perform private.log_activity(
    v_uid, 'dismiss-report', 'report', p_report_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'report_target_type', v_report.target_type,
                       'report_target_id', v_report.target_id, 'report_reason', v_report.reason)
  );
end;
$$;

-- Creator only: put a deleted item back (the same as undoing its deletion).
create or replace function public.restore_item(p_kind text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_log_id bigint;
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can restore.';
  end if;
  select l.id into v_log_id from public.activity_log l
   where l.action = 'delete' and l.target_kind = p_kind and l.target_id = p_id
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc limit 1;
  if v_log_id is null then raise exception 'That item is not in the trash.'; end if;
  perform public.undo_activity(v_log_id);
end;
$$;

-- Creator only: everything currently in the trash, with a snapshot.
create or replace function public.list_trash()
returns table (kind text, id uuid, title text, author_id uuid, deleted_at timestamptz, deleted_by uuid, deleted_reason text, snapshot jsonb)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see deleted items.';
  end if;
  return query
    select 'file'::text, t.id, t.title, t.author_id, t.deleted_at, t.deleted_by, t.deleted_reason, to_jsonb(t)
      from public.file_posts t where t.deleted_at is not null
    union all
    select 'post'::text, t.id, coalesce(t.title, left(t.body, 80)), t.author_id, t.deleted_at, t.deleted_by, t.deleted_reason, to_jsonb(t)
      from public.experience_posts t where t.deleted_at is not null
    union all
    select 'comment'::text, t.id, left(t.body, 80), t.author_id, t.deleted_at, t.deleted_by, t.deleted_reason, to_jsonb(t)
      from public.comments t where t.deleted_at is not null
    order by 5 desc;
end;
$$;

-- Creator only: give or take away a role. The Creator role itself is never
-- handed out here (it is set directly in the database; see RECOVERY.md).
create or replace function public.grant_role(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_def public.role_definitions;
  v_n integer;
  v_body text;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can give roles.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be given here.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'That person does not exist.'; end if;
  if p_role in ('watcher', 'deacon') and private.setting_true('require_2fa_staff')
     and not exists (select 1 from auth.mfa_factors where user_id = p_user_id and status = 'verified') then
    raise exception 'They need to turn on two-step sign-in (Settings) before they can be made a %.', v_def.label;
  end if;

  insert into public.user_roles (user_id, role, granted_by) values (p_user_id, p_role, v_uid)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then return; end if;

  perform private.log_activity(v_uid, 'role-granted', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));

  v_body := case p_role
    when 'watcher'  then 'You have been chosen by the Creator to become a Watcher. You can now see every post, comment and file, review reports, add notices, warn and delete.'
    when 'deacon'   then 'You have been chosen by the Creator to become a Deacon. You can now see every post and comment, review their reports, add notices, warn and delete.'
    when 'answerer' then 'The Creator has made you an Answerer. Your posts, files and comments are pinned to the top and an A badge appears next to your name.'
    when 'verified' then 'The Creator has verified you. A V badge appears next to your name and your comments are highlighted.'
    else format('The Creator has given you the %s role.', v_def.label)
  end;
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, v_body, 'role-granted', jsonb_build_object('role', p_role));
end;
$$;

create or replace function public.revoke_role(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_def public.role_definitions;
  v_n integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can take roles away.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be removed here.'; end if;

  delete from public.user_roles where user_id = p_user_id and role = p_role;
  get diagnostics v_n = row_count;
  if v_n = 0 then return; end if;

  if p_role = 'verified' then
    delete from public.verified_pins where user_id = p_user_id;
  end if;
  -- Their answers stop feeding the AI at once; if they still hold the other
  -- badge role, the next index run puts them back.
  if p_role in ('answerer', 'verified') then
    perform private.drop_kb_answers_by(p_user_id);
  end if;
  perform private.log_activity(v_uid, 'role-revoked', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, format('The Creator has removed your %s role. Your account stays as it is.', v_def.label),
          'role-revoked', jsonb_build_object('role', p_role));
end;
$$;

drop function if exists public.record_account_deletion(uuid, uuid);

-- Records that the signed-in person accepted a version of a document.
create or replace function public.accept_terms(p_kind text, p_version text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Sign in required.'; end if;
  if not exists (select 1 from public.terms_versions where kind = p_kind and version = p_version) then
    raise exception 'Unknown document version.';
  end if;
  insert into public.terms_acceptances (user_id, kind, version) values (auth.uid(), p_kind, p_version)
  on conflict do nothing;
end;
$$;

-- Which documents the signed-in member must agree to again, for one scope. Only
-- the Terms and the Copyright Policy, and only after a MATERIAL change (or when
-- they have no agreement on record). Powers the "We updated our Terms" screen;
-- the Privacy Policy is never listed (it is shown, not agreed to).
create or replace function public.pending_terms(p_scope text default 'hub')
returns table (kind text, version text)
language sql
security definer
stable
set search_path = public
as $$
  select v.kind, v.version
    from (values (1, 'terms', private.current_policy_version('terms')),
                 (2, 'copyright', private.current_policy_version('copyright'))) as v(ord, kind, version)
   where p_scope = 'hub'
     and v.version is not null
     and private.needs_reconsent(auth.uid())
   order by v.ord;
$$;
-- Superseded by record_consent (server only). Kept for the old code until the
-- deploy; it only writes the old table, which nothing reads any more.
-- accept_terms(text, text): unchanged.

-- Server only (POST /api/consent): records one agreement to the CURRENT Terms and
-- Copyright Policy for an open account. Agreeing again to versions already on
-- record is a no-op that returns the existing record.
-- The method is 'signup' or 'reconsent_after_change'.
create or replace function public.record_consent(
  p_user uuid, p_terms_version text, p_copyright_version text, p_method text, p_ui_language text
)
returns uuid
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_id uuid;
  v_lang text := p_ui_language;
begin
  perform private.require_server();
  if p_method is null or p_method not in ('signup', 'reconsent_after_change') then
    raise exception 'Unknown consent method.' using errcode = '22023';
  end if;
  if p_user is null or not exists (select 1 from public.profiles where id = p_user and account_status <> 'deleted') then
    raise exception 'No open account.' using errcode = '42501';
  end if;
  if p_terms_version is distinct from private.current_policy_version('terms')
     or p_copyright_version is distinct from private.current_policy_version('copyright') then
    raise exception 'These are not the current versions. Please reload the page.' using errcode = '22023';
  end if;
  if v_lang is not null and (length(v_lang) > 35 or v_lang !~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$') then v_lang := null; end if;
  -- One at a time per member, so a double click cannot add two rows.
  perform pg_advisory_xact_lock(hashtextextended('consent:' || p_user::text, 0));
  select r.id into v_id from public.consent_records r
   where r.user_id = p_user and r.terms_version = p_terms_version and r.copyright_version = p_copyright_version
   order by r.accepted_at, r.id
   limit 1;
  if v_id is not null then return v_id; end if;
  insert into public.consent_records (user_id, terms_version, copyright_version, method, ui_language)
  values (p_user, p_terms_version, p_copyright_version, p_method, v_lang)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.record_consent(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_consent(uuid, text, text, text, text) to service_role;

-- Server only (daily, from /api/cron/purge-trash): erases consent records
-- consent_retention_after_close_days (hub_settings; default 365 = 1 year,
-- never under 365) after the account closed. Also starts the clock for records
-- of an account that was removed some other way (for example by hand).
create or replace function public.purge_closed_consent_records()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_days integer;
  v_stamped integer;
  v_purged integer;
begin
  perform private.require_server();
  v_days := coalesce((select least(greatest(trunc((value)::numeric), 365), 36500)::integer
                        from public.hub_settings
                       where key = 'consent_retention_after_close_days' and jsonb_typeof(value) = 'number'), 1095);
  update public.consent_records r set account_closed_at = now()
   where r.account_closed_at is null and not exists (select 1 from public.profiles p where p.id = r.user_id);
  get diagnostics v_stamped = row_count;
  perform set_config('app.consent_purge_ok', 'on', true);
  delete from public.consent_records
   where account_closed_at is not null and account_closed_at < now() - make_interval(days => v_days);
  get diagnostics v_purged = row_count;
  perform set_config('app.consent_purge_ok', 'off', true);
  if v_stamped + v_purged > 0 then
    perform private.log_activity(null, 'consent-purge', null, null, null, null,
      jsonb_build_object('closed_stamped', v_stamped, 'purged', v_purged, 'days', v_days));
  end if;
  return jsonb_build_object('consent_closed_stamped', v_stamped, 'consent_purged', v_purged, 'consent_days', v_days);
end;
$$;
revoke execute on function public.purge_closed_consent_records() from public, anon, authenticated;
grant execute on function public.purge_closed_consent_records() to service_role;

revoke execute on function public.soft_delete_item(text, uuid, text) from public, anon;
revoke execute on function public.dismiss_report(uuid, text) from public, anon;
revoke execute on function public.restore_item(text, uuid) from public, anon;
revoke execute on function public.list_trash() from public, anon;
revoke execute on function public.grant_role(uuid, text) from public, anon;
revoke execute on function public.revoke_role(uuid, text) from public, anon;
revoke execute on function public.accept_terms(text, text) from public, anon;
revoke execute on function public.pending_terms(text) from public, anon;
grant execute on function public.soft_delete_item(text, uuid, text) to authenticated;
grant execute on function public.dismiss_report(uuid, text) to authenticated;
grant execute on function public.restore_item(text, uuid) to authenticated;
grant execute on function public.list_trash() to authenticated;
grant execute on function public.grant_role(uuid, text) to authenticated;
grant execute on function public.revoke_role(uuid, text) to authenticated;
grant execute on function public.accept_terms(text, text) to authenticated;
grant execute on function public.pending_terms(text) to authenticated;

-- ---- Retire the old is_admin flag ------------------------------------------
-- Everything above now decides by role. Anyone who held the old flag becomes
-- Creator (the closest match: they could do everything), the flag and the
-- public is_admin() function go, and from now on the Creator role is set
-- only in the database (see RECOVERY.md). Must stay last: it drops things the
-- older definitions above depended on.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_admin') then
    execute 'insert into public.user_roles (user_id, role) select id, ''creator'' from public.profiles where is_admin on conflict do nothing';
    execute 'alter table public.profiles drop column is_admin';
  end if;
end $$;
drop function if exists public.is_admin(uuid);
drop function if exists private.is_admin(uuid);


-- ============================================================================
-- Warnings, notices, suspension, account deletion (chat6: Warnings, Roles)
-- ============================================================================

-- Looks up an item's author and a snapshot of it (for evidence). Raises if it
-- is missing or already in the trash.
create or replace function private.item_snapshot(p_kind text, p_id uuid, out o_author uuid, out o_row jsonb)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if p_kind = 'file' then
    select author_id, to_jsonb(t) into o_author, o_row from public.file_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'post' then
    select author_id, to_jsonb(t) into o_author, o_row from public.experience_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'comment' then
    select author_id, to_jsonb(t) into o_author, o_row from public.comments t where id = p_id and deleted_at is null;
  end if;
  if o_row is null then raise exception 'That item does not exist or is already deleted.'; end if;
end;
$$;

-- Settles every open report on an item and returns the ids (so an undo can
-- reopen exactly those).
create or replace function private.settle_reports(p_kind text, p_id uuid)
returns uuid[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := case p_kind when 'file' then 'file' when 'post' then 'experience-post' else 'comment' end;
  v_ids uuid[];
begin
  select coalesce(array_agg(id), '{}') into v_ids
    from public.reports where target_type = v_type and target_id = p_id and status = 'open';
  update public.reports set status = 'resolved' where id = any (v_ids);
  return v_ids;
end;
$$;

-- Warn the person who posted something. The reason sets the level.
create or replace function public.warn_user(p_kind text, p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
  v_row jsonb;
  v_reason public.moderation_reasons;
  v_before integer;
  v_after integer;
  v_warning uuid;
  v_reports uuid[];
  v_restricted boolean := false;
  v_body text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'warn') then raise exception 'You are not allowed to warn about this kind of item.'; end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'warn' = any (applies_to) and level is not null;
  if not found then raise exception 'Pick a reason from the list.'; end if;

  select o_author, o_row into v_author, v_row from private.item_snapshot(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  select red into v_before from private.warning_counts(v_author);

  insert into public.warnings (user_id, item_kind, item_id, reason_code, level, issued_by, issued_role, snapshot)
  values (v_author, p_kind, p_id, p_reason, v_reason.level, v_uid, private.top_reviewer_role(v_uid), v_row)
  returning id into v_warning;

  select red into v_after from private.warning_counts(v_author);
  v_reports := private.settle_reports(p_kind, p_id);
  perform private.clear_pins_for_item(p_kind, p_id);

  -- Crossing 3 red starts the one-week restriction, once.
  if coalesce(v_before, 0) < 3 and v_after >= 3 then
    insert into public.restrictions (user_id, caused_by_warning, set_by, ends_at)
    values (v_author, v_warning, v_uid, now() + interval '7 days');
    v_restricted := true;
  end if;

  perform private.log_activity(
    v_uid, 'warn', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('warning_id', v_warning, 'level', v_reason.level, 'reason_label', v_reason.label,
                       'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row,
                       'record_after', private.record_text(v_author), 'restriction_started', v_restricted)
  );

  v_body := format('You received a %s warning: %s. Your record: %s. Repeated warnings lead to restrictions.',
                   v_reason.level, v_reason.label, private.record_text(v_author));
  if v_restricted then
    v_body := v_body || ' Your account is restricted for one week: you can read and download, but not post, upload or comment.';
  end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_author, v_body, 'warning', jsonb_build_object('level', v_reason.level, 'reason', p_reason, 'restricted', v_restricted));
end;
$$;

-- Add or edit the notice shown above a post, file or comment.
create or replace function public.set_notice(p_kind text, p_id uuid, p_body text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_author uuid;
  v_row jsonb;
  v_prev public.item_notices;
  v_body text;
  v_reports uuid[];
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'notice') then raise exception 'You are not allowed to add a notice here.'; end if;

  select o_author, o_row into v_author, v_row from private.item_snapshot(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  v_tier := private.top_reviewer_role(v_uid);
  v_body := nullif(btrim(coalesce(p_body, '')), '');
  if v_body is null then v_body := 'Content below is not fully correct.'; end if;
  if char_length(v_body) > 500 then raise exception 'A notice can be at most 500 characters.'; end if;

  select * into v_prev from public.item_notices where item_kind = p_kind and item_id = p_id;
  -- Only the Creator can change or remove a notice the Creator added.
  if found and v_prev.tier = 'creator' and v_tier <> 'creator' then
    raise exception 'Only the Creator can change this notice.';
  end if;

  insert into public.item_notices (item_kind, item_id, body, tier)
  values (p_kind, p_id, v_body, v_tier)
  on conflict (item_kind, item_id) do update set body = excluded.body, tier = excluded.tier, set_at = now();

  v_reports := private.settle_reports(p_kind, p_id);
  perform private.clear_pins_for_item(p_kind, p_id);
  if p_kind = 'comment' then perform private.drop_kb_for_comment(p_id); end if;

  perform private.log_activity(
    v_uid, 'notice-set', p_kind, p_id, v_author, null,
    jsonb_build_object('body', v_body, 'tier', v_tier, 'resolved_reports', to_jsonb(v_reports),
                       'previous', case when v_prev.item_id is null then null
                                        else jsonb_build_object('body', v_prev.body, 'tier', v_prev.tier, 'set_at', v_prev.set_at) end,
                       'snapshot', v_row)
  );
end;
$$;

create or replace function public.remove_notice(p_kind text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_prev public.item_notices;
  v_author uuid;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'notice') then raise exception 'You are not allowed to change notices here.'; end if;

  select * into v_prev from public.item_notices where item_kind = p_kind and item_id = p_id;
  if not found then raise exception 'There is no notice to remove.'; end if;

  v_tier := private.top_reviewer_role(v_uid);
  if v_prev.tier = 'creator' and v_tier <> 'creator' then raise exception 'Only the Creator can remove this notice.'; end if;

  v_author := private.item_author(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  delete from public.item_notices where item_kind = p_kind and item_id = p_id;

  perform private.log_activity(
    v_uid, 'notice-removed', p_kind, p_id, v_author, null,
    jsonb_build_object('previous', jsonb_build_object('body', v_prev.body, 'tier', v_prev.tier, 'set_at', v_prev.set_at))
  );
end;
$$;

-- Take back a deletion, a dismissed report, a warning or a notice change
-- (Creator only). Nothing in the log is edited: an "undo" row points at the
-- original. Deletions, notices and dismissals undo newest first per item;
-- warnings can be undone in any order because counts are recalculated.
create or replace function public.undo_activity(p_log_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_log public.activity_log;
  v_report_id uuid;
  v_warning public.warnings;
  v_prev jsonb;
  v_red integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can undo.';
  end if;

  select * into v_log from public.activity_log where id = p_log_id for update;
  if not found then raise exception 'That entry does not exist.'; end if;
  if v_log.undoes is not null then raise exception 'An undo cannot be undone.'; end if;
  if exists (select 1 from public.activity_log where undoes = p_log_id) then raise exception 'That entry was already undone.'; end if;
  if v_log.action not in ('delete', 'dismiss-report', 'warn', 'notice-set', 'notice-removed', 'suspend', 'restrict', 'delete-account') then
    raise exception 'That kind of entry cannot be undone yet.';
  end if;

  if v_log.action <> 'warn' and exists (
    select 1 from public.activity_log n
     where n.id > v_log.id and n.target_kind = v_log.target_kind and n.target_id = v_log.target_id
       and n.action not in ('warn', 'restore-account')
       and n.undoes is null
       and not exists (select 1 from public.activity_log u where u.undoes = n.id)
  ) then
    raise exception 'Undo the newer change on this item first.';
  end if;

  if v_log.action = 'delete' then
    if v_log.target_kind = 'file' then
      update public.file_posts set deleted_at = null, deleted_by = null, deleted_reason = null where id = v_log.target_id and deleted_at is not null;
    elsif v_log.target_kind = 'post' then
      update public.experience_posts set deleted_at = null, deleted_by = null, deleted_reason = null where id = v_log.target_id and deleted_at is not null;
    else
      update public.comments set deleted_at = null, deleted_by = null, deleted_reason = null where id = v_log.target_id and deleted_at is not null;
    end if;
    if not found then raise exception 'The item no longer exists.'; end if;

  elsif v_log.action = 'dismiss-report' then
    update public.reports set status = 'open' where id = v_log.target_id and status = 'dismissed';
    if not found then raise exception 'The report no longer exists.'; end if;

  elsif v_log.action = 'warn' then
    select * into v_warning from public.warnings where id = (v_log.details ->> 'warning_id')::uuid for update;
    if not found or v_warning.undone_at is not null then raise exception 'That warning was already undone.'; end if;
    update public.warnings set undone_at = now(), undone_by = v_uid where id = v_warning.id;

    select red into v_red from private.warning_counts(v_warning.user_id);
    if v_red < 3 then
      update public.restrictions set lifted_at = now(), lifted_reason = 'A warning was withdrawn'
       where user_id = v_warning.user_id and lifted_at is null and ends_at > now();
    end if;
    insert into public.notifications (user_id, body, kind, data)
    values (v_warning.user_id,
            format('A warning was withdrawn. Your record is now: %s.', private.record_text(v_warning.user_id)),
            'warning-withdrawn', jsonb_build_object('warning_id', v_warning.id));

  elsif v_log.action in ('suspend', 'delete-account') then
    if (select account_status from public.profiles where id = v_log.target_id)
       is distinct from (case v_log.action when 'suspend' then 'suspended' else 'deleted' end) then
      raise exception 'That account is no longer %.', case v_log.action when 'suspend' then 'suspended' else 'deleted' end;
    end if;
    perform private.apply_account_status(v_uid, v_log.target_id, 'active', null);
    insert into public.notifications (user_id, body, kind, data)
    values (v_log.target_id,
            case v_log.action when 'suspend' then 'Your suspension was lifted. You can use your account again.' else 'Your account was restored.' end,
            'account-restored', jsonb_build_object('undid', v_log.action));

  elsif v_log.action = 'restrict' then
    update public.restrictions set lifted_at = now(), lifted_reason = 'Undone by the Creator'
     where id = (v_log.details ->> 'restriction_id')::uuid and lifted_at is null;
    insert into public.notifications (user_id, body, kind, data)
    values (v_log.target_id, 'Your restriction was lifted.', 'restriction-lifted', '{}'::jsonb);

  elsif v_log.action in ('notice-set', 'notice-removed') then
    v_prev := v_log.details -> 'previous';
    if v_prev is null or jsonb_typeof(v_prev) = 'null' then
      delete from public.item_notices where item_kind = v_log.target_kind and item_id = v_log.target_id;
    else
      insert into public.item_notices (item_kind, item_id, body, tier, set_at)
      values (v_log.target_kind, v_log.target_id, v_prev ->> 'body', v_prev ->> 'tier', (v_prev ->> 'set_at')::timestamptz)
      on conflict (item_kind, item_id) do update set body = excluded.body, tier = excluded.tier, set_at = excluded.set_at;
    end if;
  end if;

  -- Reports that this action had settled come back, exactly as they were.
  if v_log.action in ('delete', 'warn', 'notice-set') then
    for v_report_id in select (jsonb_array_elements_text(coalesce(v_log.details -> 'resolved_reports', '[]'::jsonb)))::uuid loop
      update public.reports set status = 'open' where id = v_report_id and status = 'resolved';
    end loop;
  end if;

  perform private.log_activity(
    v_uid, 'undo', v_log.target_kind, v_log.target_id, v_log.subject_user_id, v_log.reason_code,
    jsonb_build_object('undid_action', v_log.action), p_log_id
  );
end;
$$;

-- Emergency suspension (a Watcher or the Creator; never a Deacon). Takes effect
-- at once: the account cannot sign in, post, upload or comment and its
-- content is hidden until the Creator decides.
create or replace function public.suspend_account(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason public.moderation_reasons;
  v_status text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'user', 'suspend') then raise exception 'You are not allowed to suspend accounts.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot suspend yourself.'; end if;
  if private.is_reviewer(p_user_id) then
    raise exception 'Staff accounts cannot be suspended here. Ask the Creator to remove the role first.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'suspend' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'suspend' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many suspensions in the last hour. Ask the Creator.';
  end if;

  select account_status into v_status from public.profiles where id = p_user_id;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'active' then raise exception 'That account is already suspended or deleted.'; end if;

  update public.profiles
     set account_status = 'suspended', account_status_reason = p_reason, account_status_by = v_uid, account_status_changed_at = now()
   where id = p_user_id;
  -- A far-future date, not 'infinity': the auth service cannot read infinity
  -- and would answer "Database error querying schema" instead of "banned".
  update auth.users set banned_until = now() + interval '100 years' where id = p_user_id;
  perform private.drop_kb_for_author(p_user_id);

  perform private.log_activity(v_uid, 'suspend', 'user', p_user_id, p_user_id, p_reason,
                               jsonb_build_object('reason_label', v_reason.label));

  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id,
          format('Your account was suspended while the hub''s Creator reviews it. Reason: %s.', v_reason.label),
          'account-suspended', jsonb_build_object('reason', p_reason));
  perform private.notify_creators(
    format('An account was suspended for: %s. Open the Creator panel to review it.', v_reason.label),
    'suspension-review', jsonb_build_object('user_id', p_user_id, 'reason', p_reason));
end;
$$;

-- Creator only: set an account's standing. 'active' lifts a suspension or
-- restores a deleted account (within the 30 days); 'deleted' disables it.
-- Moves an account between active / suspended / deleted: the status, the
-- sign-in ban, the AI's copy of their content and any open referral. Used by
-- set_account_status() and by undo_activity(). Returns the previous status.
create or replace function private.apply_account_status(p_actor uuid, p_user uuid, p_status text, p_reason text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old text;
begin
  select account_status into v_old from public.profiles where id = p_user for update;
  if v_old is null then raise exception 'That person does not exist.'; end if;

  update public.profiles
     set account_status = p_status, account_status_reason = p_reason, account_status_by = p_actor,
         account_status_changed_at = now()
   where id = p_user;
  -- A far-future date, not 'infinity': the auth service cannot read infinity
  -- and would answer "Database error querying schema" instead of "banned".
  update auth.users
     set banned_until = case when p_status = 'active' then null else now() + interval '100 years' end
   where id = p_user;

  if p_status <> 'active' then
    perform private.drop_kb_for_author(p_user);
  end if;
  if p_status = 'deleted' then
    update public.account_referrals set status = 'deleted', decided_by = p_actor, decided_at = now()
     where user_id = p_user and status = 'open';
  end if;
  return v_old;
end;
$$;

-- Creator only: set an account's standing. 'active' lifts a suspension or
-- restores a deleted account (within the 30 days) and is recorded as an undo
-- of the suspension/deletion; 'deleted' disables it.
create or replace function public.set_account_status(p_user_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_old text;
  v_profile jsonb;
  v_prior bigint;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if p_status not in ('active', 'deleted') then raise exception 'Unknown status.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if p_status = 'deleted' and private.has_role(p_user_id, 'creator') then raise exception 'The Creator account cannot be deleted here.'; end if;

  select to_jsonb(p) into v_profile from public.profiles p where id = p_user_id;
  v_old := private.apply_account_status(v_uid, p_user_id, p_status, p_reason);
  if v_old = p_status then return; end if;

  if p_status = 'deleted' then
    perform private.log_activity(v_uid, 'delete-account', 'user', p_user_id, p_user_id, null,
                                 jsonb_build_object('from', v_old, 'by', 'creator', 'profile', v_profile));
  else
    -- Lifting a suspension or restoring a deleted account IS the undo of it.
    select l.id into v_prior from public.activity_log l
     where l.target_kind = 'user' and l.target_id = p_user_id and l.action in ('suspend', 'delete-account')
       and not exists (select 1 from public.activity_log u where u.undoes = l.id)
     order by l.id desc limit 1;
    if v_prior is not null then
      perform private.log_activity(v_uid, 'undo', 'user', p_user_id, p_user_id, null,
                                   jsonb_build_object('undid_action', (select action from public.activity_log where id = v_prior)), v_prior);
    else
      perform private.log_activity(v_uid, 'restore-account', 'user', p_user_id, p_user_id, null, jsonb_build_object('from', v_old));
    end if;
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id, case when v_old = 'suspended' then 'Your suspension was lifted. You can use your account again.'
                            else 'Your account was restored.' end,
            'account-restored', jsonb_build_object('from', v_old));
  end if;
end;
$$;

-- Any member may delete their own account. It is disabled and hidden at once
-- and erased for good after 30 days; until then the Creator can restore it.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile jsonb;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if private.has_role(v_uid, 'creator') then
    raise exception 'The Creator account cannot be deleted from here. See RECOVERY.md.';
  end if;
  select to_jsonb(p) into v_profile from public.profiles p where id = v_uid and account_status <> 'deleted';
  if v_profile is null then raise exception 'That account is already deleted.'; end if;

  update public.profiles
     set account_status = 'deleted', account_status_reason = 'deleted by the member', account_status_by = v_uid,
         account_status_changed_at = now()
   where id = v_uid;
  update auth.users set banned_until = now() + interval '100 years' where id = v_uid;
  perform private.drop_kb_for_author(v_uid);

  perform private.log_activity(v_uid, 'delete-account', 'user', v_uid, v_uid, null,
                               jsonb_build_object('by', 'self', 'profile', v_profile));
end;
$$;

-- Creator only: apply the normal one-week restriction by hand (for example
-- after reviewing a suspension).
create or replace function public.restrict_account(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason public.moderation_reasons;
  v_restriction uuid;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  select * into v_reason from public.moderation_reasons where code = p_reason and active and 'warn' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'That person does not exist.'; end if;

  insert into public.restrictions (user_id, set_by, ends_at) values (p_user_id, v_uid, now() + interval '7 days')
  returning id into v_restriction;
  perform private.log_activity(v_uid, 'restrict', 'user', p_user_id, p_user_id, p_reason,
                               jsonb_build_object('reason_label', v_reason.label, 'days', 7, 'restriction_id', v_restriction));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, 'Your account is restricted for one week: you can read and download, but not post, upload or comment.',
          'restriction', jsonb_build_object('reason', p_reason));
end;
$$;

-- A Watcher or Deacon reports an account to the Creator once it reaches 5 red.
create or replace function public.report_to_creator(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_red integer;
begin
  if v_uid is null or not (private.has_role(v_uid, 'watcher') or private.has_role(v_uid, 'deacon')) then
    raise exception 'Only a Watcher or Deacon can report an account to the Creator.';
  end if;
  -- Two-step sign-in for staff (same rule as private.reviewer_can).
  if private.setting_true('require_2fa_staff') and not private.is_aal2() then
    raise exception 'Finish two-step sign-in first.';
  end if;
  if p_user_id = v_uid then raise exception 'You cannot report yourself.'; end if;
  select red into v_red from private.warning_counts(p_user_id);
  if v_red < 5 then raise exception 'An account can be reported to the Creator once it has 5 red warnings.'; end if;
  if exists (select 1 from public.account_referrals where user_id = p_user_id and status = 'open') then
    raise exception 'This account has already been reported.';
  end if;

  insert into public.account_referrals (user_id, reported_by) values (p_user_id, v_uid);
  perform private.log_activity(v_uid, 'report-to-creator', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('record', private.record_text(p_user_id)));
  perform private.notify_creators('An account was reported to you at 5 red warnings. Open the Creator panel → Accounts.',
                                  'account-referral', jsonb_build_object('user_id', p_user_id));
end;
$$;

-- Creator only: decide a referral.
create or replace function public.decide_referral(p_referral_id uuid, p_decision text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ref public.account_referrals;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if p_decision not in ('delete', 'dismiss') then raise exception 'Unknown decision.'; end if;
  select * into v_ref from public.account_referrals where id = p_referral_id and status = 'open' for update;
  if not found then raise exception 'That report does not exist or was already decided.'; end if;

  if p_decision = 'delete' then
    perform public.set_account_status(v_ref.user_id, 'deleted', 'repeated violations');
  else
    update public.account_referrals set status = 'dismissed', decided_by = v_uid, decided_at = now() where id = p_referral_id;
    perform private.log_activity(v_uid, 'dismiss-referral', 'user', v_ref.user_id, v_ref.user_id, null, '{}'::jsonb);
  end if;
end;
$$;

-- What reviewers see next to a person's name: a count in words, never the
-- warnings themselves.
create or replace function public.warning_summaries(p_user_ids uuid[])
returns table (user_id uuid, green integer, yellow integer, red integer, restricted boolean, account_status text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.is_reviewer(auth.uid()) then raise exception 'Reviewers only.'; end if;
  -- Two-step sign-in for staff, and an unlocked Creator panel (same rules as private.reviewer_can).
  if private.has_role(auth.uid(), 'creator') then
    if not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  elsif private.setting_true('require_2fa_staff') and not private.is_aal2() then
    raise exception 'Finish two-step sign-in first.';
  end if;
  return query
    select p.id, c.green, c.yellow, c.red, private.is_restricted(p.id), p.account_status
      from public.profiles p, lateral private.warning_counts(p.id) c
     where p.id = any (p_user_ids);
end;
$$;

-- Creator only: everything on record about one person, for review or to hand
-- to a lawyer.
create or replace function public.person_evidence(p_user_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  return jsonb_build_object(
    'profile', (select to_jsonb(p) from public.profiles p where p.id = p_user_id),
    'record', private.record_text(p_user_id),
    'warnings', coalesce((select jsonb_agg(to_jsonb(w) order by w.created_at) from public.warnings w where w.user_id = p_user_id), '[]'::jsonb),
    'restrictions', coalesce((select jsonb_agg(to_jsonb(r) order by r.started_at) from public.restrictions r where r.user_id = p_user_id), '[]'::jsonb),
    'referrals', coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at) from public.account_referrals a where a.user_id = p_user_id), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(to_jsonb(l) order by l.id) from public.activity_log l where l.subject_user_id = p_user_id), '[]'::jsonb)
  );
end;
$$;

-- ---- Erasing for good (30 days after deletion) ------------------------------
-- Run by the server (service role) from /api/cron/purge-trash, which first
-- deletes the stored files listed by list_expired_storage().


create or replace function public.purge_expired(p_days integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Never less than 30 days, whatever is asked (AOE-SEC-07): purge_expired(0) used to erase the whole trash.
  v_days integer := greatest(coalesce(p_days, 30), 30);
  v_cutoff timestamptz := now() - make_interval(days => greatest(coalesce(p_days, 30), 30));
  v_files integer;
  v_posts integer;
  v_comments integer;
  v_accounts integer;
  v_ids uuid[];
begin
  perform private.require_server();
  delete from public.file_posts where deleted_at is not null and deleted_at < v_cutoff;
  get diagnostics v_files = row_count;
  delete from public.experience_posts where deleted_at is not null and deleted_at < v_cutoff;
  get diagnostics v_posts = row_count;
  delete from public.comments where deleted_at is not null and deleted_at < v_cutoff;
  get diagnostics v_comments = row_count;
  -- An account deleted more than p_days ago (by the member or by the Creator) goes
  -- completely: its warnings, restrictions, reports about it and the activity-log
  -- entries about it, then the account itself (which takes everything it owns).
  select array_agg(id) into v_ids from public.profiles where account_status = 'deleted' and account_status_changed_at < v_cutoff;
  if v_ids is not null then
    perform set_config('app.purge_ok', 'on', true);
    delete from public.reports where (target_type in ('user', 'profile-picture') and target_id = any (v_ids))
       or (target_type = 'file' and target_id in (select id from public.file_posts where author_id = any (v_ids)))
       or (target_type = 'experience-post' and target_id in (select id from public.experience_posts where author_id = any (v_ids)))
       or (target_type = 'comment' and target_id in (select id from public.comments where author_id = any (v_ids)));
    delete from public.warnings where user_id = any (v_ids);
    delete from public.restrictions where user_id = any (v_ids);
    delete from public.account_referrals where user_id = any (v_ids);
    delete from public.activity_log where subject_user_id = any (v_ids) and action <> 'purge';
    perform set_config('app.purge_ok', 'off', true);
  end if;
  -- Removing the auth user cascades to the profile and everything it owns.
  delete from auth.users where id = any (coalesce(v_ids, '{}'::uuid[]));
  get diagnostics v_accounts = row_count;

  if v_files + v_posts + v_comments + v_accounts > 0 then
    perform private.log_activity(null, 'purge', null, null, null, null,
      jsonb_build_object('file_posts', v_files, 'posts', v_posts, 'comments', v_comments, 'accounts', v_accounts, 'days', v_days));
  end if;
  return jsonb_build_object('file_posts', v_files, 'posts', v_posts, 'comments', v_comments, 'accounts', v_accounts);
end;
$$;
revoke execute on function public.purge_expired(integer) from public, anon, authenticated;
grant execute on function public.purge_expired(integer) to service_role;

grant execute on function private.item_snapshot(text, uuid) to service_role;
grant execute on function private.settle_reports(text, uuid) to service_role;
grant execute on function private.notify_creators(text, text, jsonb) to service_role;
grant execute on function private.drop_kb_for_author(uuid) to service_role;

-- A Verified member pins one of their own posts or files to "From verified
-- voices". Refused if the item carries a notice or a warning.
create or replace function public.pin_my_item(p_board text, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not private.has_role(v_uid, 'verified') then raise exception 'Only Verified members can pin here.'; end if;
  if p_board not in ('file', 'post') then raise exception 'Unknown board.'; end if;
  if private.item_author(p_board, p_item_id) is distinct from v_uid then raise exception 'You can only pin your own items.'; end if;
  if (p_board = 'file' and not exists (select 1 from public.file_posts where id = p_item_id and deleted_at is null))
     or (p_board = 'post' and not exists (select 1 from public.experience_posts where id = p_item_id and deleted_at is null)) then
    raise exception 'That item is not available.';
  end if;
  if exists (select 1 from public.item_notices where item_kind = p_board and item_id = p_item_id) then
    raise exception 'An item with a notice cannot be pinned.';
  end if;
  if exists (select 1 from public.warnings where item_kind = p_board and item_id = p_item_id and undone_at is null) then
    raise exception 'An item that received a warning cannot be pinned.';
  end if;

  insert into public.verified_pins (user_id, board, item_id) values (v_uid, p_board, p_item_id)
  on conflict (user_id, board) do update set item_id = excluded.item_id, pinned_at = now();
end;
$$;

create or replace function public.unpin_my_item(p_board text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.verified_pins where user_id = auth.uid() and board = p_board;
$$;


-- ============================================================================
-- Creator access: the functions the panel uses (chat6: recovery keys, wrong
-- code lockout, security events). Wrong attempts are RETURNED, not raised,
-- so that the attempt is still recorded (a raised error would roll it back).
-- ============================================================================

create or replace function private.recent_events(p_user uuid, p_kind text, p_minutes integer)
returns integer
language sql
security definer
stable
set search_path = public
as $$
  select count(*)::integer from public.creator_security_events
   where user_id = p_user and kind = p_kind and at > now() - make_interval(mins => p_minutes);
$$;

create or replace function private.add_event(p_user uuid, p_kind text, p_details jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.creator_security_events (user_id, kind, details) values (p_user, p_kind, coalesce(p_details, '{}'::jsonb));
$$;

-- What the unlock screen needs to decide the next step.
create or replace function public.creator_status()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_wrong integer;
  v_last timestamptz;
begin
  if v_uid is null or not private.has_role(v_uid, 'creator') then
    return jsonb_build_object('is_creator', false);
  end if;
  v_wrong := private.recent_events(v_uid, 'code-wrong', 15) + private.recent_events(v_uid, 'key-wrong', 15);
  select max(at) into v_last from public.creator_security_events
   where user_id = v_uid and kind in ('code-wrong', 'key-wrong') and at > now() - interval '15 minutes';
  return jsonb_build_object(
    'is_creator', true,
    'has_code', exists (select 1 from public.creator_access where user_id = v_uid),
    'has_factor', exists (select 1 from auth.mfa_factors where user_id = v_uid and status = 'verified'),
    'aal2', private.is_aal2(),
    'unlocked', private.creator_unlocked(true),
    'locked', v_wrong >= 5,
    'locked_until', case when v_wrong >= 5 then v_last + interval '15 minutes' end,
    'keys_left', (select count(*) from public.creator_recovery_keys where user_id = v_uid and used_at is null)
  );
end;
$$;

-- Sets or changes the access code. First time: needs two-step sign-in. After
-- that: needs an unlocked session, or the current code.
create or replace function public.set_creator_code(p_new text, p_current text default null)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_sid uuid := private.session_id();
  v_hash text;
begin
  if v_uid is null or v_sid is null or not private.has_role(v_uid, 'creator') then raise exception 'Only the Creator can do this.'; end if;
  if not private.is_aal2() then raise exception 'Finish two-step sign-in first.'; end if;
  if p_new is null or char_length(p_new) < 10 then raise exception 'Use at least 10 characters for the access code.'; end if;

  select code_hash into v_hash from public.creator_access where user_id = v_uid;
  if v_hash is not null then
    if not private.creator_unlocked(false) and (p_current is null or crypt(p_current, v_hash) <> v_hash) then
      return jsonb_build_object('ok', false, 'error', 'The current code is not right.');
    end if;
  end if;

  insert into public.creator_access (user_id, code_hash) values (v_uid, crypt(p_new, gen_salt('bf')))
  on conflict (user_id) do update set code_hash = excluded.code_hash, updated_at = now();

  insert into public.creator_sessions (session_id, user_id, via) values (v_sid, v_uid, 'code')
  on conflict (session_id) do update set last_used_at = now(), via = 'code';
  perform private.add_event(v_uid, case when v_hash is null then 'code-created' else 'code-changed' end);
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.verify_creator_code(p_code text)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_sid uuid := private.session_id();
  v_hash text;
  v_wrong integer;
begin
  if v_uid is null or v_sid is null or not private.has_role(v_uid, 'creator') then raise exception 'Only the Creator can do this.'; end if;
  if not private.is_aal2() then raise exception 'Finish two-step sign-in first.'; end if;

  v_wrong := private.recent_events(v_uid, 'code-wrong', 15) + private.recent_events(v_uid, 'key-wrong', 15);
  if v_wrong >= 5 then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many wrong tries. Try again in 15 minutes, or use a recovery key.');
  end if;

  select code_hash into v_hash from public.creator_access where user_id = v_uid;
  if v_hash is null then return jsonb_build_object('ok', false, 'error', 'No access code has been set yet.'); end if;

  if crypt(coalesce(p_code, ''), v_hash) = v_hash then
    insert into public.creator_sessions (session_id, user_id, via) values (v_sid, v_uid, 'code')
    on conflict (session_id) do update set last_used_at = now(), via = 'code', verified_at = now();
    perform private.add_event(v_uid, 'code-ok');
    return jsonb_build_object('ok', true);
  end if;

  perform private.add_event(v_uid, 'code-wrong');
  return jsonb_build_object('ok', false, 'attempts_left', greatest(0, 4 - v_wrong),
                            'error', 'That code is not right.');
end;
$$;

-- A recovery key works once. It lets the Creator back in when the code or the
-- authenticator device is lost; the session it opens is a "recovery" session.
create or replace function public.use_recovery_key(p_key text)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_sid uuid := private.session_id();
  v_wrong integer;
  v_key public.creator_recovery_keys;
begin
  if v_uid is null or v_sid is null or not private.has_role(v_uid, 'creator') then raise exception 'Only the Creator can do this.'; end if;

  v_wrong := private.recent_events(v_uid, 'code-wrong', 15) + private.recent_events(v_uid, 'key-wrong', 15);
  if v_wrong >= 5 then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many wrong tries. Try again in 15 minutes.');
  end if;

  for v_key in select * from public.creator_recovery_keys where user_id = v_uid and used_at is null loop
    if crypt(upper(btrim(coalesce(p_key, ''))), v_key.key_hash) = v_key.key_hash then
      update public.creator_recovery_keys set used_at = now() where id = v_key.id;
      insert into public.creator_sessions (session_id, user_id, via) values (v_sid, v_uid, 'recovery')
      on conflict (session_id) do update set last_used_at = now(), via = 'recovery', verified_at = now();
      perform private.add_event(v_uid, 'recovery-used');
      perform private.log_activity(v_uid, 'recovery-key-used', 'user', v_uid, v_uid, null, '{}'::jsonb);
      insert into public.notifications (user_id, body, kind, data)
      values (v_uid, 'A recovery key was just used to open the Creator panel. If that was not you, create new keys and change the access code now.',
              'security-alert', '{}'::jsonb);
      return jsonb_build_object('ok', true,
        'keys_left', (select count(*) from public.creator_recovery_keys where user_id = v_uid and used_at is null));
    end if;
  end loop;

  perform private.add_event(v_uid, 'key-wrong');
  return jsonb_build_object('ok', false, 'error', 'That key is not right, or was already used.');
end;
$$;

-- Makes a fresh set of 6 one-time keys and replaces any unused ones. The
-- plain keys are returned ONCE; only hashes are stored.
create or replace function public.create_recovery_keys()
returns text[]
language plpgsql
security definer
volatile
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_keys text[] := '{}';
  v_key text;
  i integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  delete from public.creator_recovery_keys where user_id = v_uid and used_at is null;
  for i in 1..6 loop
    v_key := 'AOE-RK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)) || '-'
                      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)) || '-'
                      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4));
    insert into public.creator_recovery_keys (user_id, key_hash) values (v_uid, crypt(v_key, gen_salt('bf')));
    v_keys := v_keys || v_key;
  end loop;
  perform private.add_event(v_uid, 'keys-created');
  return v_keys;
end;
$$;

-- Puts the panel back behind the code now.
create or replace function public.lock_creator_panel()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.creator_sessions where session_id = private.session_id() and user_id = auth.uid();
$$;

create or replace function public.creator_security_events_list()
returns table (at timestamptz, kind text)
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  return query select e.at, e.kind from public.creator_security_events e where e.user_id = auth.uid() order by e.id desc limit 25;
end;
$$;

create or replace function public.get_hub_settings()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  return coalesce((select jsonb_object_agg(key, value) from public.hub_settings), '{}'::jsonb);
end;
$$;

create or replace function public.set_hub_setting(p_key text, p_value jsonb)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_key = 'require_2fa_staff' then
    if jsonb_typeof(p_value) <> 'boolean' then raise exception 'That setting is on or off.'; end if;
  elsif p_key = 'upload_daily_files' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 1000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a whole number of files between 0 and 1,000,000.';
    end if;
  elsif p_key = 'upload_daily_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 10000000000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 0 and 10 TB.';
    end if;
  elsif p_key = 'upload_max_file_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 1048576 or (p_value)::numeric > 2146435072 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 1 MB and 2 GB (the scanner cannot check more).';
    end if;
  else
    raise exception 'Unknown setting.';
  end if;
  insert into public.hub_settings (key, value, updated_by) values (p_key, p_value, auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null,
                               jsonb_build_object('key', p_key, 'value', p_value));
end;
$$;

-- ============================================================================
-- Daily upload allowance (Step 7). One default for everyone (hub_settings:
-- upload_daily_files, upload_daily_bytes) that the Creator can raise or lower
-- in the Creator panel at any time, plus an optional override for one member.
-- The Creator account itself is never limited. The day is the UTC day.
-- ============================================================================
create table if not exists public.upload_usage (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  files integer not null default 0,
  bytes bigint not null default 0,
  primary key (user_id, day)
);
alter table public.upload_usage enable row level security;

create table if not exists public.member_upload_limits (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  files_per_day integer check (files_per_day is null or files_per_day >= 0),
  bytes_per_day bigint check (bytes_per_day is null or bytes_per_day >= 0),
  updated_at timestamptz not null default now()
);
alter table public.member_upload_limits enable row level security;

insert into public.hub_settings (key, value) values
  ('upload_daily_files', '100'::jsonb),
  ('upload_daily_bytes', '1073741824'::jsonb)
on conflict (key) do nothing;

-- What this member may upload per day: their own override, else the hub default.
-- Returns nulls (= no limit) for the Creator.
create or replace function private.upload_limits(p_user uuid, out o_files bigint, out o_bytes bigint)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_ov public.member_upload_limits;
begin
  if private.has_role(p_user, 'creator') then
    o_files := null; o_bytes := null; return;
  end if;
  select * into v_ov from public.member_upload_limits where user_id = p_user;
  o_files := coalesce(v_ov.files_per_day,
    (select case when jsonb_typeof(value) = 'number' then (value)::numeric::bigint end from public.hub_settings where key = 'upload_daily_files'), 100);
  o_bytes := coalesce(v_ov.bytes_per_day,
    (select case when jsonb_typeof(value) = 'number' then (value)::numeric::bigint end from public.hub_settings where key = 'upload_daily_bytes'), 1073741824);
end;
$$;

-- Server only. Takes p_files / p_bytes from today's allowance if they fit;
-- atomic, so two uploads at once cannot overspend. Always answers with the
-- numbers the member needs for a clear message.
create or replace function public.take_upload_allowance(p_user uuid, p_files integer, p_bytes bigint)
returns jsonb
language plpgsql
volatile
set search_path = public
as $$
declare
  v_lf bigint;
  v_lb bigint;
  v_files integer;
  v_bytes bigint;
  v_ok boolean := false;
begin
  select o_files, o_bytes into v_lf, v_lb from private.upload_limits(p_user);
  insert into public.upload_usage (user_id, day) values (p_user, (now() at time zone 'utc')::date)
  on conflict (user_id, day) do nothing;
  update public.upload_usage
     set files = files + p_files, bytes = bytes + p_bytes
   where user_id = p_user and day = (now() at time zone 'utc')::date
     and (v_lf is null or files + p_files <= v_lf)
     and (v_lb is null or bytes + p_bytes <= v_lb)
  returning files, bytes into v_files, v_bytes;
  v_ok := v_files is not null;
  if not v_ok then
    select files, bytes into v_files, v_bytes from public.upload_usage where user_id = p_user and day = (now() at time zone 'utc')::date;
  end if;
  return jsonb_build_object(
    'ok', v_ok,
    'limit_files', v_lf, 'limit_bytes', v_lb,
    'files_left', case when v_lf is null then null else greatest(0, v_lf - v_files) end,
    'bytes_left', case when v_lb is null then null else greatest(0, v_lb - v_bytes) end);
end;
$$;

-- Server only: gives back files that did not make it into storage.
create or replace function public.refund_upload_allowance(p_user uuid, p_files integer, p_bytes bigint)
returns void
language sql
volatile
set search_path = public
as $$
  update public.upload_usage
     set files = greatest(0, files - p_files), bytes = greatest(0, bytes - p_bytes)
   where user_id = p_user and day = (now() at time zone 'utc')::date;
$$;

-- Creator panel: one member's override and today's use.
create or replace function public.member_upload_limit(p_user_id uuid)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_ov public.member_upload_limits;
  v_use public.upload_usage;
  v_lf bigint;
  v_lb bigint;
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  select * into v_ov from public.member_upload_limits where user_id = p_user_id;
  select * into v_use from public.upload_usage where user_id = p_user_id and day = (now() at time zone 'utc')::date;
  select o_files, o_bytes into v_lf, v_lb from private.upload_limits(p_user_id);
  return jsonb_build_object(
    'override_files', v_ov.files_per_day, 'override_bytes', v_ov.bytes_per_day,
    'limit_files', v_lf, 'limit_bytes', v_lb,
    'used_files', coalesce(v_use.files, 0), 'used_bytes', coalesce(v_use.bytes, 0),
    'one_time_max_file_bytes', v_ov.one_time_max_file_bytes);
end;
$$;

-- Creator panel: set (or, with both null, clear) one member's override.
create or replace function public.set_member_upload_limit(p_user_id uuid, p_files integer, p_bytes bigint)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'No such member.'; end if;
  if (p_files is not null and (p_files < 0 or p_files > 1000000)) or (p_bytes is not null and (p_bytes < 0 or p_bytes > 10000000000000)) then
    raise exception 'That limit is out of range.';
  end if;
  if p_files is null and p_bytes is null then
    delete from public.member_upload_limits where user_id = p_user_id;
  else
    insert into public.member_upload_limits (user_id, files_per_day, bytes_per_day) values (p_user_id, p_files, p_bytes)
    on conflict (user_id) do update set files_per_day = excluded.files_per_day, bytes_per_day = excluded.bytes_per_day, updated_at = now();
  end if;
  perform private.log_activity(auth.uid(), 'setting-changed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('key', 'upload_limit', 'files', p_files, 'bytes', p_bytes));
end;
$$;

-- ============================================================================
-- Virus scanner and large uploads (Step 7, scanner)
-- A file is sent by the browser straight to a private staging bucket, scanned by
-- the ClamAV service, and only if clean moved to its final place. Until then the
-- row is hidden from everyone but the uploader and reviewers.
--   uploading : the file is still being sent
--   pending   : sent; waiting for (or in) the scan
--   clean     : safe; downloadable
--   flagged   : the scanner caught something; the file was deleted
--   error     : the scanner could not finish; the file was deleted, upload again
-- ============================================================================
alter table public.file_assets drop constraint if exists file_assets_scan_status_check;
alter table public.file_assets add constraint file_assets_scan_status_check
  check (scan_status in ('uploading', 'pending', 'clean', 'flagged', 'error'));
alter table public.file_assets add column if not exists staging_key text;
alter table public.file_assets add column if not exists final_key text;
alter table public.file_assets add column if not exists final_backend text check (final_backend is null or final_backend in ('r2', 'internet-archive'));
alter table public.file_assets add column if not exists original_name text;
alter table public.file_assets add column if not exists scan_signature text;
alter table public.file_assets add column if not exists scan_attempts integer not null default 0;
alter table public.file_assets add column if not exists scan_started_at timestamptz;
alter table public.file_assets add column if not exists scan_finished_at timestamptz;
alter table public.file_assets add column if not exists multipart_upload_id text;
-- The fingerprint (ETag) of the sealed copy that is scanned and published. The
-- upload is copied to a new key nobody can write to when it is complete, and the
-- scanner refuses to scan or move anything that does not match this (AOE-SEC-01).
alter table public.file_assets add column if not exists staged_etag text;
-- When a stored file was last re-checked against fresh virus signatures (weekly job).
alter table public.file_assets add column if not exists rescanned_at timestamptz;
create index if not exists file_assets_rescan_idx on public.file_assets (rescanned_at nulls first, scan_finished_at) where scan_status = 'clean' and storage_path is not null;
create index if not exists file_assets_unfinished_idx on public.file_assets (scan_status) where scan_status in ('uploading', 'pending');

-- The VirusTotal analysis id is no longer used.
alter table public.file_assets drop column if exists scan_analysis_id;

-- Largest single file a member may upload. The Creator can change the default
-- and, once, lift it for one member who asks (the lift is used up by the next
-- upload that needs it). The scanner's own ceiling is just under 2 GB (2047 MB).
insert into public.hub_settings (key, value) values ('upload_max_file_bytes', '1073741824'::jsonb)
on conflict (key) do nothing;
alter table public.member_upload_limits add column if not exists one_time_max_file_bytes bigint
  check (one_time_max_file_bytes is null or (one_time_max_file_bytes > 0 and one_time_max_file_bytes <= 2146435072));

-- Server only: the largest file this member may send now, and the one-time lift (if any).
create or replace function public.get_upload_max_file(p_user uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'normal', coalesce((select case when jsonb_typeof(value) = 'number' then (value)::numeric::bigint end from public.hub_settings where key = 'upload_max_file_bytes'), 1073741824),
    'once', (select one_time_max_file_bytes from public.member_upload_limits where user_id = p_user),
    'unlimited', private.has_role(p_user, 'creator')
  );
$$;
revoke execute on function public.get_upload_max_file(uuid) from public, anon, authenticated;
grant execute on function public.get_upload_max_file(uuid) to service_role;

-- Server only: takes one pending file for scanning (atomic, so two triggers cannot
-- scan the same file at once). Returns nothing when it is already being scanned.
create or replace function public.claim_scan(p_asset uuid)
returns setof public.file_assets
language sql
security definer
volatile
set search_path = public
as $$
  update public.file_assets
     set scan_started_at = now(), scan_attempts = scan_attempts + 1
   where id = p_asset and scan_status = 'pending'
     and (scan_started_at is null or scan_started_at < now() - interval '30 minutes')
  returning *;
$$;
revoke execute on function public.claim_scan(uuid) from public, anon, authenticated;
grant execute on function public.claim_scan(uuid) to service_role;

-- Server only: the lift has been used.
create or replace function public.consume_one_time_max(p_user uuid)
returns void
language sql
security definer
volatile
set search_path = public
as $$
  update public.member_upload_limits set one_time_max_file_bytes = null, updated_at = now() where user_id = p_user;
$$;
revoke execute on function public.consume_one_time_max(uuid) from public, anon, authenticated;
grant execute on function public.consume_one_time_max(uuid) to service_role;

-- Creator panel: allow one member a single bigger upload (null takes it back).
create or replace function public.set_member_one_time_max(p_user_id uuid, p_bytes bigint)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'No such member.'; end if;
  if p_bytes is not null and (p_bytes <= 0 or p_bytes > 2146435072) then raise exception 'A one-time lift can be at most 2 GB.'; end if;
  insert into public.member_upload_limits (user_id, one_time_max_file_bytes) values (p_user_id, p_bytes)
  on conflict (user_id) do update set one_time_max_file_bytes = excluded.one_time_max_file_bytes, updated_at = now();
  perform private.log_activity(auth.uid(), 'setting-changed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('key', 'one_time_max_file', 'bytes', p_bytes));
end;
$$;

-- ============================================================================
-- Profile picture and profile look (Step 8)
-- The picture is re-saved by the server (nothing but a small picture survives)
-- and is visible to anyone who can open the profile. The look (frame,
-- background, post font) is cosmetic and open to every account.
-- ============================================================================
alter table public.profiles add column if not exists avatar_path text;
alter table public.profiles add column if not exists profile_frame text not null default 'none';
alter table public.profiles add column if not exists profile_background text not null default 'none';
alter table public.profiles add column if not exists post_font text not null default 'default';
alter table public.profiles drop constraint if exists profiles_profile_frame_check;
alter table public.profiles add constraint profiles_profile_frame_check check (profile_frame in ('none', 'gold', 'leaf', 'sky', 'double'));
alter table public.profiles drop constraint if exists profiles_profile_background_check;
alter table public.profiles add constraint profiles_profile_background_check check (profile_background in ('none', 'paper', 'sage', 'night'));
alter table public.profiles drop constraint if exists profiles_post_font_check;
alter table public.profiles add constraint profiles_post_font_check check (post_font in ('default', 'serif', 'rounded', 'mono'));

-- A report about someone's profile picture goes to the Creator, Watchers and Deacons.
insert into public.reviewer_permissions (role, kind, action)
select r.role, 'picture', a.action
  from (values ('creator'), ('watcher'), ('deacon')) as r(role)
  cross join (values ('view'), ('delete'), ('dismiss')) as a(action)
on conflict do nothing;

-- A reviewer, having LOOKED at the picture, removes it. The member is asked to
-- change it. Returns the stored file's name so the server can delete the file.
create or replace function public.remove_profile_picture(p_user_id uuid, p_report_id uuid)
returns text
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports;
  v_old text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'picture', 'delete') then raise exception 'You are not allowed to do this.'; end if;
  if p_user_id = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;
  select * into v_report from public.reports where id = p_report_id and status = 'open' and target_type = 'profile-picture' and target_id = p_user_id;
  if not found then raise exception 'That report does not exist or is already settled.'; end if;

  select avatar_path into v_old from public.profiles where id = p_user_id;
  update public.profiles set avatar_path = null where id = p_user_id;
  update public.reports set status = 'resolved' where target_type = 'profile-picture' and target_id = p_user_id and status = 'open';
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id,
          'Please change your profile picture. It broke the hub''s content policy: No graphic, sexual, or adult content. We removed it, and you can choose a new one in your profile.',
          'profile-picture-removed', '{}'::jsonb);
  perform private.log_activity(v_uid, 'picture-removed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('report_id', p_report_id));
  return v_old;
end;
$$;

alter table public.experience_posts add column if not exists made_with_ai boolean not null default false;

-- ============================================================================
-- Preview pictures and short videos (Step 7). Optional. A file post can have
-- several pictures and videos; an experience post one picture. Pictures are
-- re-encoded by the server (so nothing but a picture survives); videos go
-- through the malware check and stay hidden until it passes. Written only by
-- the server (service role); read through the policy below.
-- ============================================================================
create table if not exists public.post_media (
  id uuid primary key default gen_random_uuid(),
  owner_type text not null check (owner_type in ('file', 'experience')),
  owner_id uuid not null,
  kind text not null check (kind in ('image', 'video')),
  storage_backend text not null default 'r2' check (storage_backend in ('r2', 'internet-archive')),
  storage_path text,
  mime_type text not null,
  size_bytes bigint not null,
  scan_status text not null default 'pending' check (scan_status in ('pending', 'clean', 'flagged')),
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists post_media_owner_idx on public.post_media (owner_type, owner_id, sort_order);
-- Preview videos wait in the private staging bucket for the virus scanner (see the
-- scanner section above); the old VirusTotal analysis id is gone.
alter table public.post_media add column if not exists staging_key text;
alter table public.post_media add column if not exists final_key text;
alter table public.post_media add column if not exists scan_attempts integer not null default 0;
alter table public.post_media add column if not exists scan_started_at timestamptz;
alter table public.post_media drop column if exists scan_analysis_id;
alter table public.post_media enable row level security;

drop policy if exists "clean preview media is public" on public.post_media;
create policy "clean preview media is public" on public.post_media
  for select using (
    (scan_status = 'clean' and (
        (owner_type = 'file' and exists (select 1 from public.file_posts f where f.id = owner_id and f.deleted_at is null and private.author_is_active(f.author_id)))
     or (owner_type = 'experience' and exists (select 1 from public.experience_posts e where e.id = owner_id and e.deleted_at is null and private.author_is_active(e.author_id)))))
    or (owner_type = 'file' and exists (select 1 from public.file_posts f where f.id = owner_id and f.author_id = auth.uid() and f.deleted_at is null))
    or (owner_type = 'experience' and exists (select 1 from public.experience_posts e where e.id = owner_id and e.author_id = auth.uid() and e.deleted_at is null))
    or private.reviewer_can(auth.uid(), 'file', 'view')
  );

-- When a post is erased for good, its media rows go with it (the purge job
-- removes the stored bytes first; see list_expired_storage).
create or replace function private.drop_post_media()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.post_media where owner_type = tg_argv[0] and owner_id = old.id;
  return old;
end;
$$;
drop trigger if exists drop_media_file on public.file_posts;
create trigger drop_media_file after delete on public.file_posts for each row execute function private.drop_post_media('file');
drop trigger if exists drop_media_experience on public.experience_posts;
create trigger drop_media_experience after delete on public.experience_posts for each row execute function private.drop_post_media('experience');

-- A member asking for another website to be allowed.
create table if not exists public.link_host_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  host text not null check (char_length(host) between 3 and 200),
  note text check (note is null or char_length(note) <= 500),
  status text not null default 'open' check (status in ('open', 'approved', 'dismissed')),
  created_at timestamptz not null default now()
);
alter table public.link_host_requests enable row level security;
drop policy if exists "members file and see their own link requests" on public.link_host_requests;
create policy "members file and see their own link requests" on public.link_host_requests
  for select using (auth.uid() = user_id or private.creator_unlocked(false));
drop policy if exists "members can ask for a link site" on public.link_host_requests;
create policy "members can ask for a link site" on public.link_host_requests
  for insert with check (auth.uid() = user_id and status = 'open' and private.can_participate(auth.uid()));

create or replace function public.add_link_host(p_host text, p_name text)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_host text := lower(btrim(coalesce(p_host, '')));
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  v_host := regexp_replace(v_host, '^https?://', '');
  v_host := regexp_replace(v_host, '/.*$', '');
  if v_host !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' or position('.' in v_host) = 0 then raise exception 'Use just the website name, like itch.io.'; end if;
  insert into public.approved_link_hosts (host, name, active) values (v_host, left(btrim(coalesce(nullif(p_name, ''), v_host)), 80), true)
  on conflict (host) do update set name = excluded.name, active = true;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'link_host_added', 'host', v_host));
end;
$$;

create or replace function public.remove_link_host(p_host text)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  delete from public.approved_link_hosts where host = lower(btrim(p_host));
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'link_host_removed', 'host', p_host));
end;
$$;

create or replace function public.resolve_link_host_request(p_id uuid, p_approve boolean)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_req public.link_host_requests;
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  select * into v_req from public.link_host_requests where id = p_id and status = 'open';
  if not found then raise exception 'No such open request.'; end if;
  update public.link_host_requests set status = case when p_approve then 'approved' else 'dismissed' end where id = p_id;
  if p_approve then perform public.add_link_host(v_req.host, null); end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_req.user_id,
          case when p_approve then 'Your request was approved: links to ' || v_req.host || ' are now allowed.'
               else 'Your request for links to ' || v_req.host || ' was not approved this time.' end,
          'link-host-request', '{}'::jsonb);
end;
$$;

-- (Defined here, after post_media exists.)
drop function if exists public.list_expired_storage(integer);
create or replace function public.list_expired_storage(p_days integer default 30)
returns table (asset_id uuid, storage_backend text, storage_path text, game_prefix text)
language sql
security definer
stable
set search_path = public
as $$
  select a.id, a.storage_backend, a.storage_path, a.game_prefix
    from public.file_assets a
    join public.file_posts p on p.id = a.file_post_id
   where (a.storage_path is not null or a.game_prefix is not null)
     and (
       (p.deleted_at is not null and p.deleted_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 30)))
       or exists (select 1 from public.profiles pr
                   where pr.id = p.author_id and pr.account_status = 'deleted'
                     and pr.account_status_changed_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 30)))
     )
  union all
  select pr.id, 'r2'::text, pr.avatar_path, null::text
    from public.profiles pr
   where pr.avatar_path is not null and pr.account_status = 'deleted'
     and pr.account_status_changed_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 30))
  union all
  select m.id, m.storage_backend, m.storage_path, null::text
    from public.post_media m
    left join public.file_posts f on m.owner_type = 'file' and f.id = m.owner_id
    left join public.experience_posts e on m.owner_type = 'experience' and e.id = m.owner_id
   where m.storage_path is not null and ((f.id is not null and (
            (f.deleted_at is not null and f.deleted_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 30)))
            or exists (select 1 from public.profiles pr where pr.id = f.author_id and pr.account_status = 'deleted'
                          and pr.account_status_changed_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 30)))))
      or (e.id is not null and (
            (e.deleted_at is not null and e.deleted_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 30)))
            or exists (select 1 from public.profiles pr where pr.id = e.author_id and pr.account_status = 'deleted'
                          and pr.account_status_changed_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 30))))));
$$;
revoke execute on function public.list_expired_storage(integer) from public, anon, authenticated;
grant execute on function public.list_expired_storage(integer) to service_role;
revoke execute on function public.list_expired_storage(integer) from public, anon, authenticated;
grant execute on function public.list_expired_storage(integer) to service_role;

-- ============================================================================
-- Urgent reports, copyright takedown notices and appeals (Step 7)
-- ============================================================================

-- Urgent report: a serious safety concern. Shown first to every reviewer, and
-- the Creator is told at once.
alter table public.reports add column if not exists urgent boolean not null default false;
alter table public.reports add column if not exists takedown_id uuid;
-- A formal copyright notice can come from someone with no account.
alter table public.reports alter column reported_by drop not null;
create index if not exists reports_urgent_idx on public.reports (urgent) where status = 'open';

create or replace function private.notify_urgent_report()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (user_id, body, kind, data)
  select r.user_id, 'An urgent report needs attention. Open the Creator panel to see it.', 'urgent-report', jsonb_build_object('report_id', new.id)
    from public.user_roles r where r.role = 'creator';
  return new;
end;
$$;
drop trigger if exists reports_urgent_notify on public.reports;
create trigger reports_urgent_notify after insert on public.reports
  for each row when (new.urgent) execute function private.notify_urgent_report();

-- A formal copyright takedown notice (anyone may send one, account or not).
-- Written only by the server; read by the reviewers who can see the linked report.
create table if not exists public.takedown_notices (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  claimant_name text not null check (char_length(claimant_name) between 2 and 200),
  claimant_email text not null check (char_length(claimant_email) between 5 and 200),
  claimant_address text check (claimant_address is null or char_length(claimant_address) <= 500),
  rights_holder text check (rights_holder is null or char_length(rights_holder) <= 200),
  original_work text not null check (char_length(original_work) between 10 and 2000),
  infringing_url text not null check (char_length(infringing_url) between 5 and 500),
  target_type text check (target_type in ('file', 'experience-post', 'comment')),
  target_id uuid,
  good_faith boolean not null,
  accuracy_statement boolean not null,
  signature text not null check (char_length(signature) between 2 and 200),
  status text not null default 'open' check (status in ('open', 'removed', 'rejected')),
  report_id uuid
);
alter table public.takedown_notices enable row level security;
drop policy if exists "reviewers read takedown notices of reports they can see" on public.takedown_notices;
create policy "reviewers read takedown notices of reports they can see" on public.takedown_notices
  for select using (
    private.creator_unlocked(false)
    or (report_id is not null and exists (select 1 from public.reports r where r.id = report_id))
  );

-- Appeals: a member contests a warning or a restriction (or asks about another decision).
create table if not exists public.appeals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('warning', 'restriction', 'other')),
  subject_id uuid,
  message text not null check (char_length(message) between 10 and 1500),
  status text not null default 'open' check (status in ('open', 'upheld', 'recommend-overturn', 'overturned')),
  decided_by uuid,
  decided_role text,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 500),
  created_at timestamptz not null default now()
);
create unique index if not exists appeals_one_open on public.appeals (user_id, kind, subject_id)
  where status in ('open', 'recommend-overturn') and subject_id is not null;
alter table public.appeals enable row level security;
drop policy if exists "members read their own appeals" on public.appeals;
create policy "members read their own appeals" on public.appeals for select using (auth.uid() = user_id);

-- Appeal messages are translated for the reviewer who reads them (and the
-- translation is removed with the appeal). Policy pages (item_id 'slug@version')
-- are translated for readers of other languages.
alter table public.content_translations drop constraint if exists content_translations_item_type_check;
alter table public.content_translations add constraint content_translations_item_type_check
  check (item_type in ('experience-post', 'file', 'comment', 'notice', 'notification', 'appeal', 'policy'));
drop trigger if exists drop_translations_appeal on public.appeals;
create trigger drop_translations_appeal after delete on public.appeals
  for each row execute function private.drop_translations('appeal');

-- What a member can appeal, and what they already did.
create or replace function public.my_standing()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  return jsonb_build_object(
    'warnings', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', w.id, 'reason', w.reason_code, 'level', w.level, 'created_at', w.created_at, 'item_kind', w.item_kind,
               'title', coalesce(nullif(w.snapshot ->> 'title', ''), left(coalesce(w.snapshot ->> 'body', w.snapshot ->> 'description', ''), 80)))
             order by w.created_at desc)
        from public.warnings w
       where w.user_id = v_uid and w.undone_at is null and w.created_at > now() - interval '180 days'), '[]'::jsonb),
    'restriction', (
      select jsonb_build_object('id', x.id, 'ends_at', x.ends_at)
        from public.restrictions x where x.user_id = v_uid and x.lifted_at is null and x.ends_at > now()
       order by x.ends_at desc limit 1),
    'appeals', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'subject_id', a.subject_id, 'status', a.status,
                                          'decision_note', a.decision_note, 'created_at', a.created_at, 'message', a.message)
             order by a.created_at desc)
        from public.appeals a where a.user_id = v_uid), '[]'::jsonb)
  );
end;
$$;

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
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('warning', 'restriction', 'other') then raise exception 'Unknown kind of appeal.'; end if;
  if p_message is null or char_length(btrim(p_message)) not between 10 and 1500 then raise exception 'Please explain in 10 to 1,500 characters.'; end if;
  if (select count(*) from public.appeals where user_id = v_uid and created_at > now() - interval '1 day') >= 3 then
    raise exception 'You have sent several appeals today. Please wait a day.';
  end if;
  if p_kind = 'warning' and not exists (select 1 from public.warnings where id = p_subject and user_id = v_uid and undone_at is null) then
    raise exception 'That warning is not on your record.';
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

-- May this reviewer handle this appeal? Never the appellant; never the reviewer
-- who made the decision; a Creator decision can only be handled by the Creator.
create or replace function private.can_handle_appeal(p_viewer uuid, p_kind text, p_user uuid, p_subject uuid)
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_by uuid;
  v_role text;
  v_item text;
begin
  if p_viewer is null or p_viewer = p_user then return false; end if;
  if p_kind = 'warning' then
    select issued_by, issued_role, item_kind into v_by, v_role, v_item from public.warnings where id = p_subject;
  elsif p_kind = 'restriction' then
    select set_by into v_by from public.restrictions where id = p_subject;
    v_role := private.top_reviewer_role(v_by);
  end if;
  if private.creator_unlocked(false) then return true; end if;
  if p_kind = 'other' or v_role = 'creator' then return false; end if;
  if v_by is not null and p_viewer = v_by then return false; end if;
  if private.has_role(p_viewer, 'watcher') and private.reviewer_can(p_viewer, 'comment', 'view') then return true; end if;
  if private.has_role(p_viewer, 'deacon') and p_kind = 'warning' and v_item in ('post', 'comment') and private.reviewer_can(p_viewer, 'comment', 'view') then return true; end if;
  return false;
end;
$$;

create or replace function public.list_appeals()
returns table (id uuid, user_id uuid, appellant text, kind text, subject_id uuid, message text, status text, created_at timestamptz,
               reason_code text, level text, item_kind text, item_title text, ends_at timestamptz, i_am_creator boolean)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not private.is_reviewer(v_uid) then raise exception 'Not allowed.'; end if;
  return query
    select a.id, a.user_id, coalesce(nullif(p.display_name, ''), p.name), a.kind, a.subject_id, a.message, a.status, a.created_at,
           w.reason_code, w.level, w.item_kind,
           coalesce(nullif(w.snapshot ->> 'title', ''), left(coalesce(w.snapshot ->> 'body', w.snapshot ->> 'description', ''), 100)),
           x.ends_at, private.creator_unlocked(false)
      from public.appeals a
      join public.profiles p on p.id = a.user_id
      left join public.warnings w on a.kind = 'warning' and w.id = a.subject_id
      left join public.restrictions x on a.kind = 'restriction' and x.id = a.subject_id
     where a.status in ('open', 'recommend-overturn')
       and private.can_handle_appeal(v_uid, a.kind, a.user_id, a.subject_id)
       and (a.status = 'open' or private.creator_unlocked(false))
     order by a.created_at;
end;
$$;

create or replace function public.decide_appeal(p_id uuid, p_decision text, p_note text)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_a public.appeals;
  v_log bigint;
  v_creator boolean := false;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null or not private.is_reviewer(v_uid) then raise exception 'Not allowed.'; end if;
  -- Two-step sign-in for staff, and an unlocked Creator panel (same rules as private.reviewer_can).
  if private.has_role(v_uid, 'creator') then
    if not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  elsif private.setting_true('require_2fa_staff') and not private.is_aal2() then
    raise exception 'Finish two-step sign-in first.';
  end if;
  if p_decision not in ('uphold', 'recommend', 'overturn') then raise exception 'Unknown decision.'; end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.'; end if;
  select * into v_a from public.appeals where id = p_id and status in ('open', 'recommend-overturn') for update;
  if not found then raise exception 'That appeal is already decided.'; end if;
  if not private.can_handle_appeal(v_uid, v_a.kind, v_a.user_id, v_a.subject_id) then raise exception 'You cannot handle this appeal.'; end if;
  v_creator := private.creator_unlocked(true);

  if p_decision = 'recommend' then
    if v_creator then raise exception 'The Creator decides directly.'; end if;
    if v_a.kind = 'other' then raise exception 'Only the Creator handles this kind of appeal.'; end if;
    update public.appeals set status = 'recommend-overturn', decided_by = v_uid, decided_role = private.top_reviewer_role(v_uid), decided_at = now(), decision_note = v_note where id = p_id;
    perform private.log_activity(v_uid, 'appeal-decided', 'user', v_a.user_id, v_a.user_id, null, jsonb_build_object('appeal_id', p_id, 'decision', 'recommend'));
    return;
  end if;

  if p_decision = 'overturn' then
    if not v_creator then raise exception 'Only the Creator can overturn a decision.'; end if;
    if v_a.kind = 'warning' then
      select l.id into v_log from public.activity_log l
       where l.action = 'warn' and (l.details ->> 'warning_id') = v_a.subject_id::text
         and not exists (select 1 from public.activity_log u where u.undoes = l.id)
       order by l.id desc limit 1;
      if v_log is null then raise exception 'That warning was already undone.'; end if;
      perform public.undo_activity(v_log);
    elsif v_a.kind = 'restriction' then
      update public.restrictions set lifted_at = now(), lifted_reason = 'Appeal accepted by the Creator' where id = v_a.subject_id and lifted_at is null;
      insert into public.notifications (user_id, body, kind, data) values (v_a.user_id, 'Your restriction was lifted.', 'restriction-lifted', '{}'::jsonb);
    end if;
  elsif not (v_creator or private.is_reviewer(v_uid)) then
    raise exception 'Not allowed.';
  end if;

  update public.appeals
     set status = case p_decision when 'overturn' then 'overturned' else 'upheld' end,
         decided_by = v_uid, decided_role = private.top_reviewer_role(v_uid), decided_at = now(), decision_note = v_note
   where id = p_id;
  insert into public.notifications (user_id, body, kind, data)
  values (v_a.user_id,
          case p_decision when 'overturn' then 'Your appeal was accepted.' else 'Your appeal was reviewed and the decision stands.' end
            || coalesce(' ' || v_note, ''),
          'appeal-decided', jsonb_build_object('appeal_id', p_id, 'decision', p_decision));
  perform private.log_activity(v_uid, 'appeal-decided', 'user', v_a.user_id, v_a.user_id, null, jsonb_build_object('appeal_id', p_id, 'decision', p_decision));
end;
$$;

-- ============================================================================
-- "Download my data" (Step 8). Everything the hub holds about the signed-in
-- member, put together when they ask and never stored. Leaves out secrets
-- (the member's AI key), the identity of any reviewer, other people's
-- personal data, and the storage addresses of files.
-- ============================================================================
create or replace function public.export_my_data()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  return jsonb_build_object(
    'about', 'Everything AOEhub holds about your account, put together when you asked. Your AI key is never included. Files you uploaded are not in this file (you already have them); their names and sizes are.',
    'made_at', now(),
    'account', (select jsonb_build_object('email', u.email, 'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at) from auth.users u where u.id = v_uid),
    'profile', (select to_jsonb(p) - 'account_status_by' - 'avatar_path' from public.profiles p where p.id = v_uid),
    'has_profile_picture', (select avatar_path is not null from public.profiles where id = v_uid),
    'roles', coalesce((select jsonb_agg(r.role) from public.user_roles r where r.user_id = v_uid), '[]'::jsonb),
    'terms_accepted', coalesce((select jsonb_agg(to_jsonb(t)) from public.terms_acceptances t where t.user_id = v_uid), '[]'::jsonb),
    'experience_posts', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'category', e.category, 'title', e.title, 'body', e.body, 'made_with_ai', e.made_with_ai, 'views', e.views, 'created_at', e.created_at, 'deleted_at', e.deleted_at) order by e.created_at) from public.experience_posts e where e.author_id = v_uid), '[]'::jsonb),
    'file_posts', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'title', f.title, 'description', f.description, 'section', f.section, 'media_type', f.media_type, 'authorship', f.authorship, 'made_with_ai', f.made_with_ai, 'views', f.views, 'created_at', f.created_at, 'deleted_at', f.deleted_at,
        'files', coalesce((select jsonb_agg(jsonb_build_object('label', a.label, 'type', a.mime_type, 'size_bytes', a.size_bytes, 'downloads', a.downloads, 'link', a.link_url, 'is_game', a.is_game)) from public.file_assets a where a.file_post_id = f.id), '[]'::jsonb)) order by f.created_at) from public.file_posts f where f.author_id = v_uid), '[]'::jsonb),
    'comments', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'on', c.parent_type, 'on_id', c.parent_id, 'type', c.type, 'body', c.body, 'created_at', c.created_at, 'deleted_at', c.deleted_at) order by c.created_at) from public.comments c where c.author_id = v_uid), '[]'::jsonb),
    'previews', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'size_bytes', m.size_bytes, 'on', m.owner_type, 'on_id', m.owner_id, 'created_at', m.created_at)) from public.post_media m
                           where (m.owner_type = 'file' and exists (select 1 from public.file_posts f where f.id = m.owner_id and f.author_id = v_uid))
                              or (m.owner_type = 'experience' and exists (select 1 from public.experience_posts e where e.id = m.owner_id and e.author_id = v_uid))), '[]'::jsonb),
    'following', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(nullif(p.display_name, ''), p.name), 'since', fo.created_at)) from public.follows fo join public.profiles p on p.id = fo.followee_id where fo.follower_id = v_uid), '[]'::jsonb),
    'followers_count', (select count(*) from public.follows where followee_id = v_uid),
    'notifications', coalesce((select jsonb_agg(jsonb_build_object('body', n.body, 'kind', n.kind, 'read', n.read, 'created_at', n.created_at) order by n.created_at) from public.notifications n where n.user_id = v_uid), '[]'::jsonb),
    'warnings', coalesce((select jsonb_agg(jsonb_build_object('reason', w.reason_code, 'level', w.level, 'item_kind', w.item_kind, 'content_at_the_time', w.snapshot, 'created_at', w.created_at, 'withdrawn_at', w.undone_at) order by w.created_at) from public.warnings w where w.user_id = v_uid), '[]'::jsonb),
    'restrictions', coalesce((select jsonb_agg(jsonb_build_object('started_at', x.started_at, 'ends_at', x.ends_at, 'lifted_at', x.lifted_at) order by x.started_at) from public.restrictions x where x.user_id = v_uid), '[]'::jsonb),
    'appeals', coalesce((select jsonb_agg(jsonb_build_object('kind', a.kind, 'message', a.message, 'status', a.status, 'answer_note', a.decision_note, 'created_at', a.created_at, 'decided_at', a.decided_at) order by a.created_at) from public.appeals a where a.user_id = v_uid), '[]'::jsonb),
    'reports_you_sent', coalesce((select jsonb_agg(jsonb_build_object('about', r.target_type, 'reason', r.reason, 'details', r.details, 'urgent', r.urgent, 'status', r.status, 'created_at', r.created_at) order by r.created_at) from public.reports r where r.reported_by = v_uid), '[]'::jsonb),
    'link_site_requests', coalesce((select jsonb_agg(jsonb_build_object('site', q.host, 'note', q.note, 'status', q.status, 'created_at', q.created_at)) from public.link_host_requests q where q.user_id = v_uid), '[]'::jsonb),
    'pinned', coalesce((select jsonb_agg(jsonb_build_object('board', vp.board, 'item_id', vp.item_id, 'pinned_at', vp.pinned_at)) from public.verified_pins vp where vp.user_id = v_uid), '[]'::jsonb),
    'ai_settings', (select jsonb_build_object('provider', s.provider, 'model', s.model, 'key_saved', true, 'updated_at', s.updated_at) from public.user_ai_settings s where s.user_id = v_uid),
    'uploads_last_30_days', coalesce((select jsonb_agg(jsonb_build_object('day', uu.day, 'files', uu.files, 'bytes', uu.bytes) order by uu.day) from public.upload_usage uu where uu.user_id = v_uid and uu.day > current_date - 30), '[]'::jsonb)
  );
end;
$$;

-- Whether the signed-in member has turned on two-step sign-in.
create or replace function public.my_two_step_status()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'enrolled', exists (select 1 from auth.mfa_factors where user_id = auth.uid() and status = 'verified'),
    'aal2', private.is_aal2(),
    'required_for_staff', private.setting_true('require_2fa_staff'),
    'is_staff', private.is_reviewer(auth.uid())
  );
$$;

-- Creator only: send a member a private note asking them to turn on two-step
-- sign-in (so they can be made a Watcher or Deacon). Says nothing about why.
create or replace function public.ask_for_two_step(p_user_id uuid)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id and account_status = 'active') then
    raise exception 'That person does not exist.';
  end if;
  if exists (select 1 from public.notifications
              where user_id = p_user_id and kind = 'two-step-request' and created_at > now() - interval '1 day') then
    raise exception 'They were already asked in the last day.';
  end if;
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id,
          'Please turn on two-step sign-in: open Settings → Two-step sign-in and scan the picture with an authenticator app (Google Authenticator, Microsoft Authenticator or Authy). It makes your account much safer.',
          'two-step-request', '{}'::jsonb);
  perform private.log_activity(auth.uid(), 'two-step-requested', 'user', p_user_id, p_user_id, null, '{}'::jsonb);
end;
$$;

-- Creator only: look a person up by name or email (nobody is ever listed
-- without a search).
drop function if exists public.find_people(text);
create or replace function public.find_people(p_query text)
returns table (id uuid, name text, display_name text, email text, account_status text, roles text[], record text, has_two_step boolean)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_q text := btrim(coalesce(p_query, ''));
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Only the Creator can do this.'; end if;
  if char_length(v_q) < 2 then return; end if;
  return query
    select p.id, p.name, p.display_name, u.email::text, p.account_status,
           coalesce((select array_agg(r.role order by r.role) from public.user_roles r where r.user_id = p.id), '{}'::text[]),
           private.record_text(p.id),
           exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified')
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.name ilike '%' || v_q || '%' or p.display_name ilike '%' || v_q || '%' or u.email ilike '%' || v_q || '%'
     order by p.name
     limit 20;
end;
$$;

-- Creator only: accounts that need a decision (suspended, reported at 5 red)
-- and accounts that were deleted and can still be restored.
create or replace function public.creator_account_queue()
returns table (user_id uuid, name text, email text, account_status text, status_reason text,
               status_changed_at timestamptz, record text, referral_id uuid, referral_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  return query
    select p.id, p.name, u.email::text, p.account_status, p.account_status_reason, p.account_status_changed_at,
           private.record_text(p.id), a.id, a.created_at
      from public.profiles p
      join auth.users u on u.id = p.id
      left join public.account_referrals a on a.user_id = p.id and a.status = 'open'
     where p.account_status <> 'active' or a.id is not null
     order by coalesce(a.created_at, p.account_status_changed_at) desc;
end;
$$;

-- Hub announcements: Creator only, shown as coming from AOEhub (never from a
-- person). The columns that make a post an announcement are not client-writable.
create or replace function public.post_announcement(p_title text, p_body text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can post announcements.';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 200 then raise exception 'Title must be 1 to 200 characters.'; end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 5000 then raise exception 'Message must be 1 to 5000 characters.'; end if;
  insert into public.experience_posts (author_id, title, body, pinned, is_announcement)
  values (auth.uid(), btrim(p_title), btrim(p_body), true, true)
  returning id into v_id;
  return v_id;
end;
$$;

-- ============================================================================
-- Write protection (security hardening, 2026-10-11)
-- Found by testing against the live project: Supabase grants every API role
-- full write access to every public table and execute on every public
-- function by default, so (a) the earlier column revokes did nothing — a
-- member could set their own counters; and (b) server-only functions were
-- callable by anyone holding the public key. Row-level security still decided
-- WHICH rows, but not WHICH COLUMNS or which functions.
--
-- From here on: browsers (anon / authenticated) can write only the exact
-- columns listed below, and call only the functions listed below. Everything
-- else goes through SECURITY DEFINER functions or the server's service role.
-- ============================================================================

-- ---- Tables: strip all direct writes, then grant back exactly what's used --
do $$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from anon, authenticated', t.tablename);
  end loop;
end $$;

-- Tables created later must not get open write access by default either.
alter default privileges in schema public revoke insert, update, delete, truncate on tables from anon, authenticated;

-- Internal tables: the API roles have no business even reading them.
revoke all on public.kb_documents, public.kb_chunks, public.post_views from anon, authenticated;
revoke all on public.warnings, public.account_referrals from anon, authenticated;
revoke all on public.kb_document_models, public.ai_provider_state from anon, authenticated;
revoke all on public.ui_languages, public.ui_strings, public.content_translations, public.translation_usage from anon, authenticated;
revoke all on public.ui_string_tries, public.ui_fill_rest from anon, authenticated;
revoke all on public.upload_usage, public.member_upload_limits from anon, authenticated;
revoke all on public.hub_ai_keys from anon, authenticated;
revoke insert, update, delete on public.takedown_notices, public.appeals from anon, authenticated;
revoke insert, update, delete on public.post_media from anon, authenticated;
revoke insert, update, delete, truncate on public.ai_key_help from anon, authenticated;
revoke all on public.hub_settings, public.creator_access, public.creator_sessions, public.creator_recovery_keys, public.creator_security_events from anon, authenticated;
revoke all on public.restrictions from anon;

-- profiles (AOE-SEC-03): the browser may read only the public columns.
-- Region, language, onboarding answers, referral source, age check and the
-- account-status details are private: only the owner reads them, through
-- my_profile(). Staff tools read them through their own checked functions.
revoke select on public.profiles from anon, authenticated;
grant select (id, name, display_name, member_since, followers_count, following_count, files_count,
              avatar_path, profile_frame, profile_background, post_font)
  on public.profiles to anon, authenticated;

create or replace function public.my_profile()
returns setof public.profiles
language sql
security definer
stable
set search_path = public
as $$
  select * from public.profiles where id = auth.uid();
$$;
revoke execute on function public.my_profile() from public, anon;
grant execute on function public.my_profile() to authenticated, service_role;

-- profiles: only the person's own presentation fields. Counters,
-- account status and age attestation are changed by functions/triggers only.
grant update (name, display_name, onboarding_experience, onboarding_reason, referral_source, region, language, profile_frame, profile_background, post_font)
  on public.profiles to authenticated;

grant insert, delete on public.follows to authenticated;

-- file_posts / experience_posts: members create their own; views, pinned,
-- announcement flags, deletion fields are never client-written.
-- A file post is created only by the upload route, through create_file_post()
-- (AOE-SEC-05: no empty "file" posts straight through the API). Deleting is done
-- by the hub's server (/api/my-content/delete), which removes stored files first
-- and keeps reported items as evidence (AOE-SEC-12), so members get no direct delete.
revoke insert, delete on public.file_posts from authenticated;

grant insert (author_id, category, title, body, made_with_ai) on public.experience_posts to authenticated;
grant insert (user_id, host, note) on public.link_host_requests to authenticated;
revoke delete on public.experience_posts from authenticated;

-- file_assets: written only by the upload route (service role) and the scan
-- cron — a member must never be able to mark their own file "clean".
-- (No grants at all: reads go through the select policy.)

grant insert (parent_type, parent_id, parent_comment_id, author_id, type, body) on public.comments to authenticated;
revoke delete on public.comments from authenticated;

grant insert (target_type, target_id, reason, details, reported_by, urgent) on public.reports to authenticated;

grant update (read) on public.notifications to authenticated;


-- ============================================================================
-- Size and speed limits for what members write (AOE-SEC-05). Members write posts,
-- comments and reports straight into the database, so the limits live here, not
-- only in the browser. NOT VALID: only new and changed rows are checked.
-- The hub's own server jobs (no signed-in member) are not speed-limited.
-- ============================================================================
alter table public.experience_posts drop constraint if exists experience_posts_body_len;
alter table public.experience_posts add constraint experience_posts_body_len check (char_length(body) between 1 and 20000) not valid;
alter table public.experience_posts drop constraint if exists experience_posts_title_len;
alter table public.experience_posts add constraint experience_posts_title_len check (title is null or char_length(title) <= 300) not valid;
alter table public.comments drop constraint if exists comments_body_len;
alter table public.comments add constraint comments_body_len check (char_length(body) between 1 and 5000) not valid;
alter table public.file_posts drop constraint if exists file_posts_title_len;
alter table public.file_posts add constraint file_posts_title_len check (char_length(title) between 1 and 300) not valid;
alter table public.file_posts drop constraint if exists file_posts_description_len;
alter table public.file_posts add constraint file_posts_description_len check (char_length(description) <= 10000) not valid;
alter table public.reports drop constraint if exists reports_details_len;
alter table public.reports add constraint reports_details_len check (details is null or char_length(details) <= 5000) not valid;

create or replace function private.limit_member_writes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  if v_uid is null then return new; end if;  -- the hub's own server jobs
  if tg_table_name = 'comments' then
    select count(*) into v_n from public.comments where author_id = v_uid and created_at > now() - interval '10 minutes';
    if v_n >= 20 then raise exception 'You are commenting very quickly. Please wait a few minutes.'; end if;
  elsif tg_table_name = 'experience_posts' then
    select count(*) into v_n from public.experience_posts where author_id = v_uid and created_at > now() - interval '1 day';
    if v_n >= 10 then raise exception 'You can share up to 10 posts a day. Please try again tomorrow.'; end if;
  elsif tg_table_name = 'reports' then
    select count(*) into v_n from public.reports where reported_by = v_uid and created_at > now() - interval '1 hour';
    if v_n >= 30 then raise exception 'You have sent many reports this hour. Please wait a little.'; end if;
  end if;
  return new;
end;
$$;

drop trigger if exists comments_limit_writes on public.comments;
create trigger comments_limit_writes before insert on public.comments
  for each row execute function private.limit_member_writes();
drop trigger if exists experience_posts_limit_writes on public.experience_posts;
create trigger experience_posts_limit_writes before insert on public.experience_posts
  for each row execute function private.limit_member_writes();
drop trigger if exists reports_limit_writes on public.reports;
create trigger reports_limit_writes before insert on public.reports
  for each row execute function private.limit_member_writes();

-- The upload route creates file posts with this (server only), after its own checks.
create or replace function public.create_file_post(
  p_author uuid, p_title text, p_description text, p_section text, p_media_type text,
  p_authorship text, p_remix_of uuid, p_made_with_ai boolean
)
returns setof public.file_posts
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  if not private.can_participate(p_author) then
    raise exception 'This account cannot post right now.' using errcode = '42501';
  end if;
  if (select count(*) from public.file_posts where author_id = p_author and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can share up to 30 file posts a day. Please try again tomorrow.';
  end if;
  return query
  insert into public.file_posts (author_id, title, description, section, media_type, authorship, remix_of_post_id, made_with_ai)
  values (p_author, p_title, p_description, p_section, p_media_type, p_authorship, p_remix_of, coalesce(p_made_with_ai, false))
  returning *;
end;
$$;
revoke execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean) to service_role;

-- AOE-SEC-21: a file of a suspended (or deleted) member cannot be downloaded by
-- direct link; the asset follows its post's author, like the post itself.
drop policy if exists "clean file assets are publicly readable" on public.file_assets;
create policy "clean file assets are publicly readable" on public.file_assets
  for select using (
    (scan_status = 'clean'
       and exists (select 1 from public.file_posts p
                    where p.id = file_post_id and p.deleted_at is null and private.author_is_active(p.author_id)))
    or exists (select 1 from public.file_posts where id = file_post_id and author_id = auth.uid() and deleted_at is null)
    or private.reviewer_can(auth.uid(), 'file', 'view')
  );

-- ============================================================================
-- Shared rate limits (AOE-SEC-04). Counters every server process shares and that
-- survive a restart. Buckets are fingerprints (hashes) made by the server, never
-- raw addresses. Server only. Old windows are cleared as it goes.
-- ============================================================================
create table if not exists public.rate_limit_counters (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);
alter table public.rate_limit_counters enable row level security;
revoke all on public.rate_limit_counters from anon, authenticated;

create or replace function public.take_rate_limit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_window integer := greatest(coalesce(p_window_seconds, 60), 1);
  v_start timestamptz := to_timestamp(floor(extract(epoch from now()) / v_window) * v_window);
  v_hits integer;
begin
  perform private.require_server();
  if p_bucket is null or length(p_bucket) > 100 then raise exception 'Bad bucket.'; end if;
  insert into public.rate_limit_counters as c (bucket, window_start, hits)
  values (p_bucket, v_start, 1)
  on conflict (bucket, window_start) do update set hits = c.hits + 1
  returning hits into v_hits;
  if random() < 0.01 then
    delete from public.rate_limit_counters where window_start < now() - interval '2 days';
  end if;
  return v_hits <= greatest(p_limit, 0);
end;
$$;
revoke execute on function public.take_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.take_rate_limit(text, integer, integer) to service_role;

-- The hub AI's daily allowance (questions a day), kept in translation_usage under
-- the kinds 'hub-ai' and 'hub-ai-guest'. The Creator can change these numbers.
insert into public.hub_settings (key, value) values
  ('hub_ai_daily_cap', '1500'::jsonb),
  ('hub_ai_guest_daily_cap', '300'::jsonb)
on conflict (key) do nothing;
-- Each member's own daily share of the hub AI (AOE-SEC-28). 0 = members can't ask.
insert into public.hub_settings (key, value) values
  ('hub_ai_member_daily_cap', '100'::jsonb)
on conflict (key) do nothing;
-- How long consent records are kept after an account closes (policy item 1;
-- Privacy Policy section 13). Days; never less than 365 whatever is set.
insert into public.hub_settings (key, value) values
  ('consent_retention_after_close_days', '365'::jsonb)
on conflict (key) do nothing;

-- ---- Functions: only the listed ones are callable from a browser ----------
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind = 'f'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

-- Functions members may call (always as themselves; each checks auth.uid()).
grant execute on function public.set_my_ai_key(text, text, text) to authenticated;
grant execute on function public.remove_my_ai_key() to authenticated;
grant execute on function public.soft_delete_item(text, uuid, text) to authenticated;
grant execute on function public.dismiss_report(uuid, text) to authenticated;
grant execute on function public.undo_activity(bigint) to authenticated;
grant execute on function public.restore_item(text, uuid) to authenticated;
grant execute on function public.list_trash() to authenticated;
grant execute on function public.grant_role(uuid, text) to authenticated;
grant execute on function public.revoke_role(uuid, text) to authenticated;
grant execute on function public.accept_terms(text, text) to authenticated;
grant execute on function public.pending_terms(text) to authenticated;
grant execute on function public.post_announcement(text, text) to authenticated;
grant execute on function public.warn_user(text, uuid, text) to authenticated;
grant execute on function public.set_notice(text, uuid, text) to authenticated;
grant execute on function public.remove_notice(text, uuid) to authenticated;
grant execute on function public.suspend_account(uuid, text) to authenticated;
grant execute on function public.set_account_status(uuid, text, text) to authenticated;
grant execute on function public.delete_my_account() to authenticated;
grant execute on function public.restrict_account(uuid, text) to authenticated;
grant execute on function public.report_to_creator(uuid) to authenticated;
grant execute on function public.decide_referral(uuid, text) to authenticated;
grant execute on function public.warning_summaries(uuid[]) to authenticated;
grant execute on function public.person_evidence(uuid) to authenticated;
grant execute on function public.find_people(text) to authenticated;
grant execute on function public.creator_status() to authenticated;
grant execute on function public.set_creator_code(text, text) to authenticated;
grant execute on function public.verify_creator_code(text) to authenticated;
grant execute on function public.use_recovery_key(text) to authenticated;
grant execute on function public.create_recovery_keys() to authenticated;
grant execute on function public.lock_creator_panel() to authenticated;
grant execute on function public.creator_security_events_list() to authenticated;
grant execute on function public.get_hub_settings() to authenticated;
grant execute on function public.set_hub_setting(text, jsonb) to authenticated;
grant execute on function public.member_upload_limit(uuid) to authenticated;
grant execute on function public.export_my_data() to authenticated;
grant execute on function public.my_standing() to authenticated;
grant execute on function public.file_appeal(text, uuid, text) to authenticated;
grant execute on function public.list_appeals() to authenticated;
grant execute on function public.decide_appeal(uuid, text, text) to authenticated;
grant execute on function public.remove_profile_picture(uuid, uuid) to authenticated;
grant execute on function public.add_link_host(text, text) to authenticated;
grant execute on function public.remove_link_host(text) to authenticated;
grant execute on function public.resolve_link_host_request(uuid, boolean) to authenticated;
grant execute on function public.add_hub_ai_key(text, text, text) to authenticated;
grant execute on function public.set_hub_ai_key_active(uuid, boolean) to authenticated;
grant execute on function public.remove_hub_ai_key(uuid) to authenticated;
grant execute on function public.list_hub_ai_keys() to authenticated;
grant execute on function public.set_member_upload_limit(uuid, integer, bigint) to authenticated;
grant execute on function public.set_member_one_time_max(uuid, bigint) to authenticated;
grant execute on function public.my_two_step_status() to authenticated;
grant execute on function public.set_ai_key_help(text, text[], text, boolean) to authenticated;
grant execute on function public.list_ai_key_help() to authenticated;
grant execute on function public.ask_for_two_step(uuid) to authenticated;
grant execute on function public.pin_my_item(text, uuid) to authenticated;
grant execute on function public.unpin_my_item(text) to authenticated;
grant execute on function public.creator_account_queue() to authenticated;
grant execute on function public.my_profile() to authenticated;
-- list_expired_storage, purge_expired, get_upload_max_file, consume_one_time_max, claim_scan: server (service role) only.
-- record_view, record_download, record_account_deletion,
-- get_user_ai_key, match_kb_chunks: server (service role) only.
-- record_consent, purge_closed_consent_records: server (service role) only.
-- add_copyright_strike, clear_copyright_strike, close_account_for_infringement, is_email_banned,
-- purge_closed_strike_records: server (service role) only (granted in the strikes section).
-- Takedown case functions (set_takedown_decision, file_counter_notice, restore_after_counter_notice,
-- process_takedown_timers, ...): server (service role) only (granted in the appeal windows section).

-- ============================================================================
-- Sign-up records acceptance of ALL six policy documents (Terms, Content,
-- Community, Safety, Copyright, Privacy). For databases created before
-- "community" and "copyright" existed: widen the allowed kinds and add the
-- draft versions. (A fresh database already has them from the table above.)
-- When the final texts are ready, add version '1.0' rows here the same way.
-- ============================================================================
alter table public.terms_versions drop constraint if exists terms_versions_kind_check;
alter table public.terms_versions add constraint terms_versions_kind_check
  check (kind in ('terms', 'content-policy', 'safety-policy', 'privacy', 'community', 'copyright'));
insert into public.terms_versions (kind, version, scope, summary) values
  ('privacy',   'draft-1', 'hub', 'Placeholder until the final Privacy Policy text is approved.'),
  ('community', 'draft-1', 'hub', 'Placeholder until the final Community Policy text is approved.'),
  ('copyright', 'draft-1', 'hub', 'Placeholder until the final Copyright and Takedown Policy text is approved.')
on conflict (kind, version) do nothing;

-- Reason names reworded 2026-10-31 (the Content Policy does not allow
-- removal for "wrong ideas" or "harmful ideology"); r7 wording is in the app.
update public.moderation_reasons set label = 'Harmful content (as defined in the Terms and Conditions)' where code = 'harmful';
update public.moderation_reasons set label = 'Breaks a rule in the Terms and Conditions',
  note = 'Renamed 2026-10-31: the Terms and Conditions do not allow removal for "wrong ideas".' where code = 'wrong-ideas';
update public.moderation_reasons set label = 'Something else that worries me (please explain)' where code = 'other';

-- ============================================================================
-- Buzzora Board (news, law and regulation about homeschooling and
-- unschooling) and "Videos" picks (links to videos on other platforms).
--
-- Both live in experience_posts so comments, reports, review, trash, restore,
-- translation and the "Show original" switch all work with no extra code.
--   board 'experience' (default) = the AOE Experience Board
--   board 'buzzora'              = the Buzzora Board
-- Posts are written by the AOEhub system account (see src/lib/buzzora/system-user.ts):
-- by the daily AI jobs, or by the Creator / a Watcher through the staff routes.
-- Only those can create such posts; members cannot, even by calling the database directly.
-- ============================================================================
alter table public.experience_posts add column if not exists board text not null default 'experience';
alter table public.experience_posts add column if not exists buzz_kind text;
alter table public.experience_posts add column if not exists country text;
alter table public.experience_posts add column if not exists sources jsonb;
alter table public.experience_posts add column if not exists is_ai boolean not null default false;
alter table public.experience_posts add column if not exists link_url text;
alter table public.experience_posts add column if not exists link_platform text;
alter table public.experience_posts add column if not exists posted_by uuid;

alter table public.experience_posts drop constraint if exists experience_posts_board_check;
alter table public.experience_posts add constraint experience_posts_board_check check (board in ('experience', 'buzzora'));
alter table public.experience_posts drop constraint if exists experience_posts_buzz_kind_check;
alter table public.experience_posts add constraint experience_posts_buzz_kind_check check (buzz_kind is null or buzz_kind in ('news', 'law', 'regulation'));
alter table public.experience_posts drop constraint if exists experience_posts_link_platform_check;
alter table public.experience_posts add constraint experience_posts_link_platform_check
  check (link_platform is null or link_platform in ('youtube', 'bilibili', 'tiktok', 'xiaohongshu', 'wechat', 'facebook'));
alter table public.experience_posts drop constraint if exists experience_posts_category_check;
alter table public.experience_posts add constraint experience_posts_category_check
  check (category in ('philosophy', 'starting-out', 'milestones', 'struggles', 'curriculum-reviews', 'reflections', 'just-sharing', 'question', 'videos'));

create index if not exists experience_posts_board_idx on public.experience_posts (board, created_at desc);
create unique index if not exists experience_posts_link_url_uniq on public.experience_posts (link_url) where link_url is not null;

-- Only the Creator and Watchers (or the server's own jobs, which have no signed-in user and
-- check the role themselves) may create Buzzora posts, Videos posts, AI posts or posts with
-- links/sources. Changing an existing post is guarded only when it changes those things, so a
-- Deacon can still delete or restore one through the normal review tools.
create or replace function private.guard_curated_posts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_curated boolean;
begin
  v_curated := new.board = 'buzzora' or new.category = 'videos' or new.is_ai
               or new.link_url is not null or new.link_platform is not null
               or new.buzz_kind is not null or new.sources is not null;
  if tg_op = 'UPDATE' then
    v_curated := v_curated and (
      new.board is distinct from old.board or new.category is distinct from old.category
      or new.is_ai is distinct from old.is_ai or new.link_url is distinct from old.link_url
      or new.link_platform is distinct from old.link_platform or new.buzz_kind is distinct from old.buzz_kind
      or new.sources is distinct from old.sources
    );
  end if;
  if v_curated and auth.uid() is not null
     and not (private.has_role(auth.uid(), 'creator') or private.has_role(auth.uid(), 'watcher')) then
    raise exception 'Only the Creator and Watchers can post here.';
  end if;
  return new;
end;
$$;

drop trigger if exists experience_posts_guard_curated on public.experience_posts;
create trigger experience_posts_guard_curated
  before insert or update on public.experience_posts
  for each row execute function private.guard_curated_posts();

-- Links the daily jobs have already looked at (so the same article is not judged twice).
-- Server only: no one signed in can read or write it.
create table if not exists public.buzz_seen_urls (
  url_hash text primary key,
  url text not null,
  verdict text not null,
  seen_at timestamptz not null default now()
);
alter table public.buzz_seen_urls enable row level security;
revoke all on public.buzz_seen_urls from anon, authenticated;
create index if not exists buzz_seen_urls_seen_at_idx on public.buzz_seen_urls (seen_at);

-- Daily limits and switches (the Creator can change them in hub_settings without a deploy).
insert into public.hub_settings (key, value) values
  ('buzzora_enabled', 'true'::jsonb),
  ('buzzora_daily_cap', '3'::jsonb),
  ('video_picks_enabled', 'true'::jsonb),
  ('video_picks_daily_cap', '3'::jsonb)
on conflict (key) do nothing;

-- ============================================================================
-- Daily automatic policy check (decided by Clara, 2026-11-17).
-- Once a day the AI reads NEW posts and comments and, when it thinks one
-- breaks the Terms and Conditions, files an ordinary report (no reporter:
-- the details start with "AOEhub auto-check"). It never deletes, hides or
-- warns. Each item is checked only once, so an item whose report was
-- dismissed is never reported by the auto-check again.
-- ============================================================================
create table if not exists public.auto_checks (
  item_type text not null check (item_type in ('experience-post', 'comment')),
  item_id uuid not null,
  flagged boolean not null default false,
  checked_at timestamptz not null default now(),
  primary key (item_type, item_id)
);
alter table public.auto_checks enable row level security;
revoke all on public.auto_checks from anon, authenticated;

insert into public.hub_settings (key, value) values
  ('auto_check_enabled', 'true'::jsonb),
  ('auto_check_daily_cap', '200'::jsonb)
on conflict (key) do nothing;

-- ============================================================================
-- Stored file locations are server-only (AOE-SEC-25). Visitors and members may
-- read the display columns of a file record; where it is stored (bucket keys,
-- game folder, upload ids, ETag, scan details) is read only by the hub's server.
-- ============================================================================
revoke select on public.file_assets from anon, authenticated;
grant select (id, file_post_id, label, mime_type, downloads, scan_status, created_at,
              size_bytes, is_link, link_url, link_host, is_game)
  on public.file_assets to anon, authenticated;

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
--    copyright_strike_retention_after_close_days (365) after the account closed;
--    ban hashes ban_hash_retention_days (365) after the closing or the end of the
--    ban, whichever is later. Both never under 365 days (1 year: Carita, 27 Nov
--    2026; to change it, change the settings, not the code).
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
  ('copyright_strike_retention_after_close_days', '365'::jsonb),
  ('ban_hash_retention_days', '365'::jsonb),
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



-- ============================================================================
-- Migration 35: Block list for banned files and links
-- ============================================================================

-- Block list for banned files and links (owner's choice, Dec 14 2026).
--
-- Two lists that a Watcher (after two-step sign-in) or the Creator (panel unlocked) can add to and remove from:
--   public.blocked_file_hashes  the SHA-256 fingerprint of a file that must never be uploaded again
--   public.blocked_links        a whole site (kind 'domain', also blocks its sub-sites) or one exact address (kind 'url')
-- Each entry keeps a reason, who added it and when. Nobody writes the tables directly: the functions
-- add_blocklist_entry, remove_blocklist_entry and block_files_of_post do it and write the activity log.
-- Checks:
--   * uploads: the server computes the SHA-256 of every uploaded file (api/upload/complete), saves it in the
--     new column file_assets.sha256, and refuses the file if the fingerprint is on the list;
--   * posts, comments, file pages and file links: a trigger refuses new or changed text that contains a
--     blocked site or address (the message names the block list; the app shows a friendly message).
--     Edits that do not change the text (for example a soft delete) are never refused.
-- Safe to run twice.

-- 1. Tables ---------------------------------------------------------------------------------------------
create table if not exists public.blocked_file_hashes (
  sha256     text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  reason     text not null check (char_length(btrim(reason)) between 3 and 300),
  added_by   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.blocked_links (
  pattern    text primary key check (char_length(pattern) between 3 and 300 and pattern = lower(pattern) and pattern !~ '\s'),
  kind       text not null check (kind in ('domain', 'url')),
  reason     text not null check (char_length(btrim(reason)) between 3 and 300),
  added_by   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.file_assets add column if not exists sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$');
create index if not exists file_assets_sha256_idx on public.file_assets (sha256) where sha256 is not null;

-- 2. Who may manage the lists ------------------------------------------------------------------------------
create or replace function private.can_manage_blocklist()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (private.creator_unlocked(false) or private.watcher_ready(auth.uid()));
$$;
revoke execute on function private.can_manage_blocklist() from public, anon;
grant execute on function private.can_manage_blocklist() to authenticated;

alter table public.blocked_file_hashes enable row level security;
alter table public.blocked_links enable row level security;
revoke all on public.blocked_file_hashes, public.blocked_links from anon, authenticated;
grant select on public.blocked_file_hashes, public.blocked_links to authenticated;
grant all on public.blocked_file_hashes, public.blocked_links to service_role;

drop policy if exists "watchers and the creator read the file block list" on public.blocked_file_hashes;
create policy "watchers and the creator read the file block list" on public.blocked_file_hashes
  for select using (private.can_manage_blocklist());
drop policy if exists "watchers and the creator read the link block list" on public.blocked_links;
create policy "watchers and the creator read the link block list" on public.blocked_links
  for select using (private.can_manage_blocklist());

-- 3. Link helpers ---------------------------------------------------------------------------------------
-- One written form for every address: lower case, no "https://", no "www.", no trailing slash.
create or replace function private.normalize_link(p_text text)
returns text
language sql
immutable
as $$
  select nullif(rtrim(regexp_replace(regexp_replace(lower(btrim(coalesce(p_text, ''))), '^[a-z][a-z0-9+.-]*://', ''), '^www\.', ''), '/'), '');
$$;

-- The first blocked site or address found in a piece of text, or null.
create or replace function private.blocked_link_in(p_text text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_link text;
  v_host text;
  v_hit text;
begin
  if p_text is null or p_text = '' or not exists (select 1 from public.blocked_links) then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_host := split_part(split_part(v_link, '/', 1), ':', 1);
    select b.pattern into v_hit from public.blocked_links b
     where (b.kind = 'domain' and (v_host = b.pattern or right(v_host, char_length(b.pattern) + 1) = '.' || b.pattern))
        or (b.kind = 'url' and (v_link = b.pattern
             or (starts_with(v_link, b.pattern) and substr(v_link, char_length(b.pattern) + 1, 1) in ('/', '?', '#'))))
     limit 1;
    if v_hit is not null then return v_hit; end if;
  end loop;
  return null;
end;
$$;
revoke execute on function private.blocked_link_in(text) from public, anon, authenticated;

-- 4. The trigger on posts, comments, file pages and file links -------------------------------------------
create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources']
    when 'comments' then array['body']
    when 'file_posts' then array['title', 'description', 'changelog']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists experience_posts_refuse_blocked_links on public.experience_posts;
create trigger experience_posts_refuse_blocked_links before insert or update on public.experience_posts
  for each row execute function private.refuse_blocked_links();
drop trigger if exists comments_refuse_blocked_links on public.comments;
create trigger comments_refuse_blocked_links before insert or update on public.comments
  for each row execute function private.refuse_blocked_links();
drop trigger if exists file_posts_refuse_blocked_links on public.file_posts;
create trigger file_posts_refuse_blocked_links before insert or update on public.file_posts
  for each row execute function private.refuse_blocked_links();
drop trigger if exists file_assets_refuse_blocked_links on public.file_assets;
create trigger file_assets_refuse_blocked_links before insert or update on public.file_assets
  for each row execute function private.refuse_blocked_links();

-- 5. Managing the lists -------------------------------------------------------------------------------
-- p_kind: 'file' (a SHA-256 fingerprint, 64 letters and digits), 'domain' (a site) or 'url' (one address).
create or replace function public.add_blocklist_entry(p_kind text, p_value text, p_reason text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_value text;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'Write a reason (3 to 300 characters).'; end if;
  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'blocklist-add' and created_at > now() - interval '1 hour') >= 50 then
    raise exception 'Too many block list changes in the last hour. Please wait.';
  end if;
  if p_kind = 'file' then
    v_value := lower(btrim(coalesce(p_value, '')));
    if v_value !~ '^[0-9a-f]{64}$' then raise exception 'A file fingerprint must be 64 letters and digits (SHA-256).'; end if;
    insert into public.blocked_file_hashes (sha256, reason, added_by) values (v_value, v_reason, v_uid)
    on conflict (sha256) do nothing;
  elsif p_kind in ('domain', 'url') then
    v_value := private.normalize_link(p_value);
    if p_kind = 'domain' then v_value := split_part(split_part(coalesce(v_value, ''), '/', 1), ':', 1); end if;
    if v_value is null or char_length(v_value) > 300 or v_value ~ '\s'
       or (p_kind = 'domain' and v_value !~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
       or (p_kind = 'url' and v_value !~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:[/?#]|$)') then
      raise exception 'That does not look like a web address.';
    end if;
    insert into public.blocked_links (pattern, kind, reason, added_by) values (v_value, p_kind, v_reason, v_uid)
    on conflict (pattern) do nothing;
  else
    raise exception 'Unknown block list.';
  end if;
  perform private.log_activity(v_uid, 'blocklist-add', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', v_value, 'reason', v_reason), null);
  return v_value;
end;
$$;

create or replace function public.remove_blocklist_entry(p_kind text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if p_kind = 'file' then
    delete from public.blocked_file_hashes where sha256 = lower(btrim(coalesce(p_value, '')));
  elsif p_kind in ('domain', 'url') then
    delete from public.blocked_links where pattern = p_value and kind = p_kind;
  else
    raise exception 'Unknown block list.';
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'That entry is not on the block list.'; end if;
  perform private.log_activity(v_uid, 'blocklist-remove', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', p_value), null);
end;
$$;

-- Block the fingerprints of every file uploaded with one file page (used from the review panel).
-- Returns how many fingerprints were added. Files uploaded before migration 35 have no fingerprint.
create or replace function public.block_files_of_post(p_post_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'Write a reason (3 to 300 characters).'; end if;
  insert into public.blocked_file_hashes (sha256, reason, added_by)
  select distinct a.sha256, v_reason, v_uid from public.file_assets a
   where a.file_post_id = p_post_id and a.sha256 is not null
  on conflict (sha256) do nothing;
  get diagnostics v_n = row_count;
  perform private.log_activity(v_uid, 'blocklist-add', 'file', p_post_id, private.item_author('file', p_post_id), null,
                               jsonb_build_object('kind', 'file', 'post_id', p_post_id, 'added', v_n, 'reason', v_reason), null);
  return v_n;
end;
$$;

revoke execute on function public.add_blocklist_entry(text, text, text) from public, anon;
revoke execute on function public.remove_blocklist_entry(text, text) from public, anon;
revoke execute on function public.block_files_of_post(uuid, text) from public, anon;
grant execute on function public.add_blocklist_entry(text, text, text) to authenticated;
grant execute on function public.remove_blocklist_entry(text, text) to authenticated;
grant execute on function public.block_files_of_post(uuid, text) to authenticated;

-- For the upload route (server only): the first blocked site or address in a piece of text, or null,
-- so a file page with a blocked link is refused with a clear message before anything is stored.
create or replace function public.blocked_link_check(p_text text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select private.blocked_link_in(p_text);
$$;
revoke execute on function public.blocked_link_check(text) from public, anon, authenticated;
grant execute on function public.blocked_link_check(text) to service_role;


-- ============================================================================
-- Migration 36: Watchers can lift suspensions
-- ============================================================================

-- Watchers can lift suspensions (owner's choice, Dec 14 2026: "Make it that the watcher can also lift a suspension").
--
-- New function public.lift_suspension(p_user_id, p_note). Allowed for a reviewer whose role has the new
-- permission ('user', 'lift'): Watchers and the Creator (Deacons cannot). Same rules as suspend_account:
--   * two-step sign-in for Watchers (private.reviewer_can), an unlocked panel for the Creator,
--   * never on staff accounts (Watcher, Deacon, Creator) and never on yourself,
--   * at most 5 lifts per hour per person,
--   * only an account that is suspended now (not deleted, not active).
-- A Watcher cannot lift a suspension that the Creator put on (the Creator decides those).
-- Everything else in set_account_status (restore a deleted account, delete) stays Creator-only and unchanged.
-- The lift is logged as the undo of the suspension, so the activity log and undo history stay correct.
-- Safe to run twice.

alter table public.reviewer_permissions drop constraint if exists reviewer_permissions_action_check;
alter table public.reviewer_permissions add constraint reviewer_permissions_action_check
  check (action in ('view', 'notice', 'warn', 'delete', 'dismiss', 'suspend', 'lift'));

insert into public.reviewer_permissions (role, kind, action) values
  ('watcher', 'user', 'lift'),
  ('creator', 'user', 'lift')
on conflict do nothing;

create or replace function public.lift_suspension(p_user_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_by uuid;
  v_prior bigint;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'user', 'lift') then raise exception 'You are not allowed to lift suspensions.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if private.is_reviewer(p_user_id) then
    raise exception 'Staff accounts cannot be changed here. Ask the Creator.';
  end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.'; end if;

  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'lift-suspension' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many suspensions lifted in the last hour. Ask the Creator.';
  end if;

  select account_status, account_status_by into v_status, v_by from public.profiles where id = p_user_id for update;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'suspended' then raise exception 'That account is not suspended.'; end if;
  if not private.has_role(v_uid, 'creator') and v_by is not null and private.has_role(v_by, 'creator') then
    raise exception 'The Creator suspended this account, so only the Creator can lift it.';
  end if;

  perform private.apply_account_status(v_uid, p_user_id, 'active', null);

  -- Logged as the undo of the suspension it lifts (like the Creator's lift in set_account_status).
  select l.id into v_prior from public.activity_log l
   where l.target_kind = 'user' and l.target_id = p_user_id and l.action = 'suspend'
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc limit 1;
  perform private.log_activity(v_uid, 'lift-suspension', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('note', v_note), v_prior);

  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, 'Your suspension was lifted. You can use your account again.', 'account-restored',
          jsonb_build_object('from', 'suspended'));
  if not private.has_role(v_uid, 'creator') then
    perform private.notify_creators('A Watcher lifted a suspension. Open the Creator panel → Activity log to see it.',
                                    'suspension-lifted', jsonb_build_object('user_id', p_user_id));
  end if;
end;
$$;
revoke execute on function public.lift_suspension(uuid, text) from public, anon;
grant execute on function public.lift_suspension(uuid, text) to authenticated;


-- ============================================================================
-- Migration 37: Watchers give and remove copyright strikes
-- ============================================================================

-- Watchers can give and remove copyright strikes for normal members (owner's choice, Dec 14 2026).
--
-- Before: add_copyright_strike and clear_copyright_strike were Creator-only, and a Watcher could not act on a
-- takedown case that had an active strike (migration 34).
-- Now a Watcher may:
--   * give a strike (add_copyright_strike) and remove one (clear_copyright_strike, which the case
--     functions also call when a restore or an overturned appeal clears the strike),
--   * see the strike list of a member and the members at the strike limit (staff are left out for a Watcher),
--   * act on takedown cases that have an active strike (the check in require_takedown_staff is gone).
-- Rules for a Watcher: never on staff accounts (Watcher, Deacon, Creator), never on yourself, at most 10 strike
-- changes (given or removed) per hour, every change is logged, and the Creator gets a notification.
-- Still Creator-only: closing an account for infringement (close_account_for_infringement) and strikes of staff.
-- The server route checks the signed-in person (can_handle_takedown_cases from migration 34) and the
-- database functions check the role again. Function bodies are the live ones (read Dec 14 2026) with only
-- the role check changed. Needs migration 34 (watcher_ready, can_handle_takedown_cases). Safe to run twice.

create or replace function private.require_strike_staff(p_staff uuid, p_user uuid, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  if p_user is null or p_user = p_staff then raise exception 'Choose another member.' using errcode = '22023'; end if;
  if private.is_reviewer(p_user) then
    raise exception 'Only the Creator can change the strikes of a staff account.' using errcode = '42501';
  end if;
  if (select count(*) from public.activity_log
       where actor_id = p_staff and action in ('copyright-strike', 'copyright-strike-cleared')
         and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'Too many strike changes in the last hour. Ask the Creator.' using errcode = '22023';
  end if;
end;
$$;
revoke execute on function private.require_strike_staff(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.add_copyright_strike(p_staff uuid, p_user uuid, p_notice_id uuid, p_target_type text, p_target_id uuid, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_new boolean := false;
  v_count integer;
  v_limit integer := private.int_setting('copyright_strike_limit', 3, 1, 100);
begin
  perform private.require_server();
  perform private.require_strike_staff(p_staff, p_user, 'copyright-strike');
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
  if v_new and not private.has_role(p_staff, 'creator') then
    perform private.notify_creators('A Watcher gave a member a copyright strike. Open the Creator panel → Activity log to see it.',
      'copyright-strike-by-watcher', jsonb_build_object('user_id', p_user, 'strike_id', v_id, 'active_strikes', v_count));
  end if;
  if v_new and v_count >= v_limit then
    perform private.notify_creators('A member reached the copyright strike limit. Open the Creator panel to review the account.',
      'copyright-strike-limit', jsonb_build_object('user_id', p_user, 'active_strikes', v_count));
  end if;
  return jsonb_build_object('strike_id', v_id, 'new', v_new, 'active_strikes', v_count, 'strike_limit', v_limit, 'limit_reached', v_count >= v_limit);
end;
$function$;

create or replace function public.clear_copyright_strike(p_staff uuid, p_strike_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  if p_reason is null or p_reason not in ('counter_notice_restore', 'appeal_overturned', 'notice_withdrawn', 'staff_error') then
    raise exception 'Unknown reason.' using errcode = '22023';
  end if;
  select user_id into v_user from public.copyright_strikes where id = p_strike_id and cleared_at is null;
  if v_user is null then raise exception 'No such strike, or it is already cleared.' using errcode = '22023'; end if;
  perform private.require_strike_staff(p_staff, v_user, 'copyright-strike-cleared');
  update public.copyright_strikes set cleared_at = now(), cleared_by = p_staff, cleared_reason = p_reason
   where id = p_strike_id and cleared_at is null
  returning user_id into v_user;
  if v_user is null then raise exception 'No such strike, or it is already cleared.' using errcode = '22023'; end if;
  perform private.log_activity(p_staff, 'copyright-strike-cleared', 'user', v_user, v_user, null,
    jsonb_build_object('strike_id', p_strike_id, 'reason', p_reason));
  if not private.has_role(p_staff, 'creator') then
    perform private.notify_creators('A Watcher removed a copyright strike. Open the Creator panel → Activity log to see it.',
      'copyright-strike-cleared-by-watcher', jsonb_build_object('user_id', v_user, 'strike_id', p_strike_id, 'reason', p_reason));
  end if;
end;
$function$;

create or replace function public.list_copyright_strikes(p_user uuid)
 RETURNS SETOF copyright_strikes
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- The Creator sees any member. A Watcher (after two-step sign-in) sees members who are not staff.
  if auth.uid() is null or not (private.creator_unlocked(true)
       or (private.watcher_ready(auth.uid()) and not private.is_reviewer(p_user))) then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  return query select * from public.copyright_strikes where user_id = p_user order by created_at desc;
end;
$function$;

create or replace function public.copyright_strike_queue()
 RETURNS TABLE(user_id uuid, name text, active_strikes integer, strike_limit integer, last_strike_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every member at the limit. A Watcher (after two-step sign-in) sees the ones who are not staff.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  return query
  select p.id, coalesce(nullif(p.display_name, ''), p.name), private.active_strike_count(p.id),
         private.int_setting('copyright_strike_limit', 3, 1, 100),
         (select max(s.created_at) from public.copyright_strikes s where s.user_id = p.id)
    from public.profiles p
   where p.account_status <> 'deleted'
     and (v_all or not private.is_reviewer(p.id))
     and private.active_strike_count(p.id) >= private.int_setting('copyright_strike_limit', 3, 1, 100)
   order by 5 desc;
end;
$function$;

-- Case actions no longer stop at a strike (strikes can now be handled by a Watcher too).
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
end;
$$;


-- ============================================================================
-- Migration 38: Watchers handle comment cases and lift Creator suspensions
-- ============================================================================

-- Watchers: copyright cases about comments, and lifting suspensions the Creator put on (owner's choice, Dec 14 2026).
--
-- 1. Takedown cases: a Watcher may now also handle cases about COMMENTS (before: files and posts only).
--    private.require_takedown_staff, takedown_case_queue and list_copyright_appeals are the migration 34/37
--    versions with the "files and posts only" test relaxed to "the notice points at an item". A notice that
--    points nowhere (no target) is still the Creator's alone.
-- 2. lift_suspension: a Watcher may also lift a suspension that the Creator put on. Still never on staff or
--    yourself, at most 5 lifts per hour, logged as the undo of the suspension, and the Creator is told.
-- Needs migrations 34, 36 and 37. Safe to run twice.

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
  if v_type is null then
    raise exception 'Only the Creator can handle this case.' using errcode = '42501';
  end if;
end;
$$;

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
     where (v_all or n.target_type is not null)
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
                              where n0.id = a.notice_id and n0.target_type is not null))
     order by a.created_at;
end;
$function$;

create or replace function public.lift_suspension(p_user_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_prior bigint;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'user', 'lift') then raise exception 'You are not allowed to lift suspensions.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if private.is_reviewer(p_user_id) then
    raise exception 'Staff accounts cannot be changed here. Ask the Creator.';
  end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.'; end if;

  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'lift-suspension' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many suspensions lifted in the last hour. Ask the Creator.';
  end if;

  select account_status into v_status from public.profiles where id = p_user_id for update;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'suspended' then raise exception 'That account is not suspended.'; end if;

  perform private.apply_account_status(v_uid, p_user_id, 'active', null);

  -- Logged as the undo of the suspension it lifts (like the Creator's lift in set_account_status).
  select l.id into v_prior from public.activity_log l
   where l.target_kind = 'user' and l.target_id = p_user_id and l.action = 'suspend'
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc limit 1;
  perform private.log_activity(v_uid, 'lift-suspension', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('note', v_note), v_prior);

  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, 'Your suspension was lifted. You can use your account again.', 'account-restored',
          jsonb_build_object('from', 'suspended'));
  if not private.has_role(v_uid, 'creator') then
    perform private.notify_creators('A Watcher lifted a suspension. Open the Creator panel → Activity log to see it. You can suspend the account again there.',
                                    'suspension-lifted', jsonb_build_object('user_id', p_user_id));
  end if;
end;
$$;


-- ============================================================================
-- Migration 40: Answerer and Verified pins
-- ============================================================================

-- Answerer and Verified pins (Carita via Robin, 14 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of this branch
-- (pin tick-box on the new post and new file pages, the pins card on the profile, the pinned area on the boards).
-- Safe to run more than once. Mirrors nothing in supabase/schema.sql yet: append this file there when the branch is merged.
--  * Before: only Verified members could pin, ONE post and ONE file (table verified_pins, key user + board).
--  * Now: Answerers AND Verified members can pin their own posts and files, up to the cap below IN TOTAL
--    (setting member_pins_max in hub_settings, default 3, between 1 and 10). Key is user + board + item.
--  * Unpin: members unpin their own pins; the Creator (unlocked) can unpin anyone's pin.
--  * When someone loses their LAST badge role (Answerer or Verified), all their pins are removed.
--  * RLS is unchanged: everyone can read the pins; nobody can write them except through these functions.

alter table public.verified_pins drop constraint if exists verified_pins_pkey;
alter table public.verified_pins add constraint verified_pins_pkey primary key (user_id, board, item_id);
create index if not exists verified_pins_board_pinned_at_idx on public.verified_pins (board, pinned_at desc);

create or replace function public.pin_my_item(p_board text, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_max integer := private.int_setting('member_pins_max', 3, 1, 10);
begin
  if v_uid is null or not (private.has_role(v_uid, 'verified') or private.has_role(v_uid, 'answerer')) then
    raise exception 'Only Answerers and Verified members can pin here.';
  end if;
  if p_board not in ('file', 'post') then raise exception 'Unknown board.'; end if;
  if private.item_author(p_board, p_item_id) is distinct from v_uid then raise exception 'You can only pin your own items.'; end if;
  if (p_board = 'file' and not exists (select 1 from public.file_posts where id = p_item_id and deleted_at is null))
     or (p_board = 'post' and not exists (select 1 from public.experience_posts where id = p_item_id and deleted_at is null and board = 'experience')) then
    raise exception 'That item is not available.';
  end if;
  if exists (select 1 from public.item_notices where item_kind = p_board and item_id = p_item_id) then
    raise exception 'An item with a notice cannot be pinned.';
  end if;
  if exists (select 1 from public.warnings where item_kind = p_board and item_id = p_item_id and undone_at is null) then
    raise exception 'An item that received a warning cannot be pinned.';
  end if;

  -- One pin at a time per person (two quick taps cannot get past the cap).
  perform pg_advisory_xact_lock(hashtext('verified_pins:' || v_uid::text));
  if exists (select 1 from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id) then
    return;  -- already pinned: nothing to do
  end if;
  if (select count(*) from public.verified_pins where user_id = v_uid) >= v_max then
    raise exception 'You can pin up to % items. Unpin one first.', v_max;
  end if;
  insert into public.verified_pins (user_id, board, item_id) values (v_uid, p_board, p_item_id);
end;
$$;

-- p_item_id null = remove all of the caller's own pins on that board (the old one-argument behaviour).
-- The Creator (unlocked) can remove anyone's pin on a given item.
drop function if exists public.unpin_my_item(text);
create or replace function public.unpin_my_item(p_board text, p_item_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  if p_item_id is null then
    delete from public.verified_pins where user_id = v_uid and board = p_board;
  elsif private.creator_unlocked(true) then
    delete from public.verified_pins where board = p_board and item_id = p_item_id;
  else
    delete from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id;
  end if;
end;
$$;

revoke execute on function public.pin_my_item(text, uuid) from public, anon;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.pin_my_item(text, uuid) to authenticated;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;

-- Losing the last badge role (Answerer or Verified) removes every pin the person had.
create or replace function private.clear_pins_when_badge_lost()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.user_roles where user_id = old.user_id and role in ('answerer', 'verified')) then
    delete from public.verified_pins where user_id = old.user_id;
  end if;
  return old;
end;
$$;
revoke execute on function private.clear_pins_when_badge_lost() from public, anon, authenticated;

drop trigger if exists user_roles_clear_pins on public.user_roles;
create trigger user_roles_clear_pins after delete on public.user_roles
  for each row when (old.role in ('answerer', 'verified')) execute function private.clear_pins_when_badge_lost();

-- The Creator's "take a role away" used to delete the person's pins whenever the Verified role was removed,
-- even if they were still an Answerer. Replaced: same function, only that deletion is removed; pins now
-- clear only when the person has lost BOTH badge roles (trigger above).
create or replace function public.revoke_role(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_def public.role_definitions;
  v_n integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can take roles away.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be removed here.'; end if;

  delete from public.user_roles where user_id = p_user_id and role = p_role;
  get diagnostics v_n = row_count;
  if v_n = 0 then return; end if;

  -- (Changed in migration 40: pins are NOT cleared here. The trigger user_roles_clear_pins clears them
  --  only when the person no longer holds either the Answerer or the Verified badge.)
  -- Their answers stop feeding the AI at once; if they still hold the other
  -- badge role, the next index run puts them back.
  if p_role in ('answerer', 'verified') then
    perform private.drop_kb_answers_by(p_user_id);
  end if;
  perform private.log_activity(v_uid, 'role-revoked', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, format('The Creator has removed your %s role. Your account stays as it is.', v_def.label),
          'role-revoked', jsonb_build_object('role', p_role));
end;
$$;


-- ============================================================================
-- Migration 41: Weekly email remembers which pinned items were sent
-- ============================================================================

-- Weekly best-posts email: remember which pinned items each member has already been emailed (Carita via Robin, 14 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of this branch (src/lib/digest/run.ts).
-- Safe to run more than once. Needs migration 30 (the weekly email) first. Append to supabase/schema.sql when the branch is merged.
--  * digest_items_sent: one row per member and pinned item that was put in an email. Nobody can read or write it
--    through the site (row rules on, no rules added, rights removed); only the hub's server (service role) uses it.
--  * digest_sent_items(member): the items that member already got.   digest_mark_items_sent(member, boards, ids): record new ones.
--  * Nothing here changes who is emailed: the weekly email stays an UNTICKED opt-in and the policy version is not touched.

create table if not exists public.digest_items_sent (
  user_id uuid not null references public.profiles (id) on delete cascade,
  board text not null check (board in ('file', 'post')),
  item_id uuid not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, board, item_id)
);
alter table public.digest_items_sent enable row level security;
revoke all on table public.digest_items_sent from public, anon, authenticated;
grant select, insert, delete on table public.digest_items_sent to service_role;

create or replace function public.digest_sent_items(p_user uuid)
returns table (board text, item_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select s.board, s.item_id from public.digest_items_sent s where s.user_id = p_user;
$$;

create or replace function public.digest_mark_items_sent(p_user uuid, p_boards text[], p_ids uuid[])
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.digest_items_sent (user_id, board, item_id)
  select p_user, b, i
    from unnest(coalesce(p_boards, '{}'), coalesce(p_ids, '{}')) as x(b, i)
   where b in ('file', 'post')
  on conflict do nothing;
$$;

revoke execute on function public.digest_sent_items(uuid) from public, anon, authenticated;
revoke execute on function public.digest_mark_items_sent(uuid, text[], uuid[]) from public, anon, authenticated;
grant execute on function public.digest_sent_items(uuid) to service_role;
grant execute on function public.digest_mark_items_sent(uuid, text[], uuid[]) to service_role;


-- ============================================================================
-- Migration 39: People search refreshes the Creator idle timer
-- ============================================================================

-- Creator panel: searching for people counts as using the panel (Dec 14 2026).
--
-- find_people (the People search) checked the unlocked Creator panel with creator_unlocked(false), which does not
-- refresh the 30-minute idle timer, so a Creator who only searched for people could be locked out in the middle
-- of work. It now uses creator_unlocked(true), like every Creator action (role changes, restores, the case
-- queues and so on already do): each search by the unlocked Creator restarts the 30 minutes.
-- Nothing else changes: the idle limit stays 30 minutes in private.creator_unlocked, a locked panel is still
-- refused with the same message, and the passive reads that a page load makes (get_hub_settings, list_appeals,
-- warning_summaries ...) still do NOT refresh the timer. The function is no longer marked STABLE because it now
-- writes the last-used time (inside creator_unlocked). The body is the live one (read Dec 14 2026) with only
-- those two changes. The app shows the clear "locked after 30 minutes" message with an Unlock button by
-- asking creator_status, so no other database function needs a new error code.
-- Safe to run twice.

create or replace function public.find_people(p_query text)
 RETURNS TABLE(id uuid, name text, display_name text, email text, account_status text, roles text[], record text, has_two_step boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_q text := btrim(coalesce(p_query, ''));
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if char_length(v_q) < 2 then return; end if;
  return query
    select p.id, p.name, p.display_name, u.email::text, p.account_status,
           coalesce((select array_agg(r.role order by r.role) from public.user_roles r where r.user_id = p.id), '{}'::text[]),
           private.record_text(p.id),
           exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified')
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.name ilike '%' || v_q || '%' or p.display_name ilike '%' || v_q || '%' or u.email ilike '%' || v_q || '%'
     order by p.name
     limit 20;
end;
$function$;


-- ============================================================================
-- Migration 42: custom AI service, first-time-questions marker, edit check, key-help translations
-- ============================================================================

-- Migration 20261217_42: custom AI service, first-time-questions marker, edit permission check, key-help translations.
-- (Dec 17, 2026 fixes, items 6, 7 and 14.)

-- 1) "First-time questions done" marker. The "mainland China or not" question is gone, so profiles.region no
--    longer tells whether someone finished /onboarding. Older accounts that answered it count as done.
alter table public.profiles add column if not exists onboarded_at timestamptz;
update public.profiles set onboarded_at = coalesce(member_since, now()) where onboarded_at is null and region is not null;
grant update (onboarded_at) on public.profiles to authenticated;

-- 2) Can the signed-in member post or edit right now? (Same rule as posting: active, not restricted, not Creator.)
--    Used by /api/my-content/edit before it saves an edited post or file description.
create or replace function public.my_can_participate()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select private.can_participate(auth.uid());
$$;
revoke execute on function public.my_can_participate() from public, anon;
grant execute on function public.my_can_participate() to authenticated, service_role;

-- 3) "Add your own" AI service: a name and an https address (OpenAI-style API). The address is checked again
--    on the server (public internet only) when it is saved and every time it is used.
alter table public.user_ai_settings add column if not exists custom_name text;
alter table public.user_ai_settings add column if not exists base_url text;
alter table public.user_ai_settings drop constraint if exists user_ai_settings_provider_check;
alter table public.user_ai_settings add constraint user_ai_settings_provider_check
  check (provider in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow', 'custom'));
alter table public.user_ai_settings drop constraint if exists user_ai_settings_custom_check;
alter table public.user_ai_settings add constraint user_ai_settings_custom_check
  check (
    (provider <> 'custom' and custom_name is null and base_url is null)
    or (provider = 'custom'
        and custom_name is not null and char_length(custom_name) between 1 and 60
        and base_url is not null and char_length(base_url) <= 300 and base_url ~ '^https://[^\s/?#@]+(/[^\s?#]*)?$')
  );

drop function if exists public.set_my_ai_key(text, text, text);
create or replace function public.set_my_ai_key(p_provider text, p_model text, p_key text,
                                                p_custom_name text default null, p_base_url text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing uuid;
  v_secret uuid;
  v_name text := nullif(btrim(coalesce(p_custom_name, '')), '');
  v_url text := nullif(btrim(coalesce(p_base_url, '')), '');
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if p_provider not in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow', 'custom') then raise exception 'Unsupported provider.'; end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/-]{1,100}$' then raise exception 'Invalid model name.'; end if;
  if p_key is null or char_length(p_key) not between 8 and 512 then raise exception 'Invalid key.'; end if;
  if p_provider = 'custom' then
    if v_name is null or char_length(v_name) > 60 then raise exception 'Invalid service name.'; end if;
    if v_url is null or char_length(v_url) > 300 or v_url !~ '^https://[^\s/?#@]+(/[^\s?#]*)?$' then raise exception 'Invalid service address.'; end if;
  else
    v_name := null;
    v_url := null;
  end if;

  select vault_secret_id into v_existing from public.user_ai_settings where user_id = v_uid;
  if v_existing is not null then
    perform vault.update_secret(v_existing, p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
    v_secret := v_existing;
  else
    v_secret := vault.create_secret(p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
  end if;

  insert into public.user_ai_settings (user_id, provider, model, vault_secret_id, custom_name, base_url)
  values (v_uid, p_provider, p_model, v_secret, v_name, v_url)
  on conflict (user_id) do update
    set provider = excluded.provider, model = excluded.model,
        vault_secret_id = excluded.vault_secret_id, custom_name = excluded.custom_name,
        base_url = excluded.base_url, updated_at = now();
end;
$$;
revoke execute on function public.set_my_ai_key(text, text, text, text, text) from public, anon;
grant execute on function public.set_my_ai_key(text, text, text, text, text) to authenticated;

drop function if exists public.get_user_ai_key(uuid);
create or replace function public.get_user_ai_key(p_user_id uuid)
returns table (provider text, model text, api_key text, custom_name text, base_url text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  select s.provider, s.model, v.decrypted_secret, s.custom_name, s.base_url
  from public.user_ai_settings s
  join vault.decrypted_secrets v on v.id = s.vault_secret_id
  where s.user_id = p_user_id;
end;
$$;
revoke execute on function public.get_user_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.get_user_ai_key(uuid) to service_role;

-- 4) The "how to get a key" help rows are translated like posts.
alter table public.content_translations drop constraint if exists content_translations_item_type_check;
alter table public.content_translations add constraint content_translations_item_type_check
  check (item_type in ('experience-post', 'file', 'comment', 'notice', 'notification', 'appeal', 'policy', 'key-help'));


-- ============================================================================
-- Migration 43: unpinning says why it did not work
-- ============================================================================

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


-- ============================================================================
-- Migration 44: Watcher and Deacon invitations
-- ============================================================================

-- Migration 20261217_44: Watcher and Deacon invitations (Dec 17, 2026, item 9).
-- Before: when two-step sign-in is required for staff and the person had not turned it on, the Creator's
-- Watcher/Deacon box was greyed out and "Ask them" only sent an English reminder to the bell. Nothing told
-- the person they had been chosen, and turning on two-step sign-in afterwards gave them nothing: the
-- Creator had to come back and try again. So "the Creator can't add a Watcher and the Watcher can't see
-- the invite".
-- Now: grant_role keeps an invitation (role_invites) and sends a 'role-invite' message instead of refusing.
-- As soon as the person has two-step sign-in on, accept_role_invites() (called by the site after they turn
-- it on, and at every sign-in) gives them the role. Invitations last 30 days and the Creator can cancel one.
create table if not exists public.role_invites (
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('watcher', 'deacon')),
  invited_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, role)
);
alter table public.role_invites enable row level security;
drop policy if exists "members read their own role invites" on public.role_invites;
create policy "members read their own role invites" on public.role_invites
  for select using (auth.uid() = user_id);
revoke all on public.role_invites from anon, authenticated;
grant select on public.role_invites to authenticated;

create or replace function private.role_granted_body(p_role text, p_label text)
returns text
language sql
immutable
as $$
  select case p_role
    when 'watcher'  then 'You have been chosen by the Creator to become a Watcher. You can now see every post, comment and file, review reports, add notices, warn and delete.'
    when 'deacon'   then 'You have been chosen by the Creator to become a Deacon. You can now see every post and comment, review their reports, add notices, warn and delete.'
    when 'answerer' then 'The Creator has made you an Answerer. Your posts, files and comments are pinned to the top and an A badge appears next to your name.'
    when 'verified' then 'The Creator has verified you. A V badge appears next to your name and your comments are highlighted.'
    else format('The Creator has given you the %s role.', p_label)
  end;
$$;
revoke execute on function private.role_granted_body(text, text) from public, anon, authenticated;

create or replace function public.grant_role(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_def public.role_definitions;
  v_n integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can give roles.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be given here.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'That person does not exist.'; end if;
  if p_role in ('watcher', 'deacon') and private.setting_true('require_2fa_staff')
     and not exists (select 1 from auth.mfa_factors where user_id = p_user_id and status = 'verified') then
    -- Two-step sign-in is not on yet: keep an invitation instead of refusing.
    if exists (select 1 from public.user_roles where user_id = p_user_id and role = p_role) then return; end if;
    insert into public.role_invites (user_id, role, invited_by) values (p_user_id, p_role, v_uid)
    on conflict (user_id, role) do update set invited_by = excluded.invited_by, created_at = now();
    perform private.log_activity(v_uid, 'role-invited', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id,
            format('The Creator has invited you to become a %s. Turn on two-step sign-in (Settings → Two-step sign-in) and you get the role straight away.', v_def.label),
            'role-invite', jsonb_build_object('role', p_role));
    return;
  end if;

  insert into public.user_roles (user_id, role, granted_by) values (p_user_id, p_role, v_uid)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  delete from public.role_invites where user_id = p_user_id and role = p_role;
  if v_n = 0 then return; end if;

  perform private.log_activity(v_uid, 'role-granted', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, private.role_granted_body(p_role, v_def.label), 'role-granted', jsonb_build_object('role', p_role));
end;
$$;
revoke execute on function public.grant_role(uuid, text) from public, anon;
grant execute on function public.grant_role(uuid, text) to authenticated;

-- The signed-in member takes up their invitations once two-step sign-in is on. Returns the roles given.
create or replace function public.accept_role_invites()
returns setof text
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  r record;
  v_n integer;
  v_label text;
begin
  if v_uid is null then return; end if;
  delete from public.role_invites where user_id = v_uid and created_at < now() - interval '30 days';
  if not exists (select 1 from public.role_invites where user_id = v_uid) then return; end if;
  if not exists (select 1 from auth.mfa_factors where user_id = v_uid and status = 'verified') then return; end if;
  if not exists (select 1 from public.profiles where id = v_uid and account_status = 'active') or private.is_restricted(v_uid) then return; end if;
  for r in delete from public.role_invites where user_id = v_uid returning role, invited_by loop
    if r.invited_by is null or not private.has_role(r.invited_by, 'creator') then continue; end if;
    insert into public.user_roles (user_id, role, granted_by) values (v_uid, r.role, r.invited_by)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then continue; end if;
    select label into v_label from public.role_definitions where code = r.role;
    perform private.log_activity(r.invited_by, 'role-granted', 'user', v_uid, v_uid, null, jsonb_build_object('role', r.role, 'via', 'invite'));
    insert into public.notifications (user_id, body, kind, data)
    values (v_uid, private.role_granted_body(r.role, coalesce(v_label, r.role)), 'role-granted', jsonb_build_object('role', r.role));
    return next r.role;
  end loop;
end;
$$;
revoke execute on function public.accept_role_invites() from public, anon;
grant execute on function public.accept_role_invites() to authenticated;

-- Creator only: the invitations still waiting, and cancelling one.
create or replace function public.list_role_invites()
returns table (user_id uuid, role text, created_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Only the Creator can do this.'; end if;
  return query
    select i.user_id, i.role, i.created_at from public.role_invites i
     where i.created_at >= now() - interval '30 days'
     order by i.created_at desc;
end;
$$;
revoke execute on function public.list_role_invites() from public, anon;
grant execute on function public.list_role_invites() to authenticated;

create or replace function public.cancel_role_invite(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  delete from public.role_invites where user_id = p_user_id and role = p_role;
  if found then
    perform private.log_activity(auth.uid(), 'role-invite-cancelled', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  end if;
end;
$$;
revoke execute on function public.cancel_role_invite(uuid, text) from public, anon;
grant execute on function public.cancel_role_invite(uuid, text) to authenticated;


-- ============================================================================
-- Migration 45: the Answerers' daily email of new questions
-- ============================================================================

-- Migration 20261217_45: the Answerers' daily email of new questions (Dec 17, 2026, item 8).
-- Once a day (scheduled job /api/cron/answerer-digest), every Answerer gets ONE email listing the new posts in
-- the "Question" category since their last such email, and only on days when there is at least one. Their own
-- questions are left out. Each email has a signed "stop these emails" link (switch off only).
-- Everything here is for the server (service role) only.
alter table public.profiles add column if not exists answerer_digest_off boolean not null default false;
alter table public.profiles add column if not exists answerer_digest_last_at timestamptz;

-- Answerers who may get today's email: active, confirmed email, not switched off, nothing sent in 20 hours.
create or replace function public.answerer_digest_due(p_limit integer default 500)
returns table (user_id uuid, email text, language text, last_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, u.email::text, p.language, p.answerer_digest_last_at
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
    join auth.users u on u.id = p.id
   where r.role = 'answerer'
     and p.account_status = 'active' and not p.answerer_digest_off
     and u.email is not null and u.email_confirmed_at is not null
     and (p.answerer_digest_last_at is null or p.answerer_digest_last_at < now() - interval '20 hours')
   order by p.id
   limit greatest(least(p_limit, 2000), 0);
$$;

-- New questions (at most 7 days back) that everyone can see: not deleted, author active.
create or replace function public.answerer_digest_questions(p_since timestamptz)
returns table (id uuid, title text, body text, author_id uuid, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.title, e.body, e.author_id, e.created_at
    from public.experience_posts e
   where e.category = 'question' and e.board = 'experience' and e.deleted_at is null
     and e.created_at > greatest(coalesce(p_since, now() - interval '1 day'), now() - interval '7 days')
     and private.author_is_active(e.author_id)
   order by e.created_at desc
   limit 50;
$$;

-- Claim before sending, so two runs at the same time cannot both email the same Answerer.
-- Returns the previous time (or null) when claimed; nothing when someone else already claimed.
create or replace function public.answerer_digest_claim(p_user uuid)
returns table (claimed boolean, previous timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prev timestamptz;
begin
  select answerer_digest_last_at into v_prev from public.profiles where id = p_user for update;
  if not found or (v_prev is not null and v_prev >= now() - interval '20 hours') then
    return query select false, v_prev;
    return;
  end if;
  update public.profiles set answerer_digest_last_at = now() where id = p_user;
  return query select true, v_prev;
end;
$$;

-- A send that failed for a temporary reason gives the Answerer back (the previous time is restored).
create or replace function public.answerer_digest_release(p_user uuid, p_previous timestamptz)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set answerer_digest_last_at = p_previous where id = p_user;
$$;

-- The signed link in the email: switch these emails off (never on).
create or replace function public.answerer_digest_turn_off(p_user uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set answerer_digest_off = true where id = p_user;
$$;

revoke execute on function public.answerer_digest_due(integer) from public, anon, authenticated;
revoke execute on function public.answerer_digest_questions(timestamptz) from public, anon, authenticated;
revoke execute on function public.answerer_digest_claim(uuid) from public, anon, authenticated;
revoke execute on function public.answerer_digest_release(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.answerer_digest_turn_off(uuid) from public, anon, authenticated;
grant execute on function public.answerer_digest_due(integer) to service_role;
grant execute on function public.answerer_digest_questions(timestamptz) to service_role;
grant execute on function public.answerer_digest_claim(uuid) to service_role;
grant execute on function public.answerer_digest_release(uuid, timestamptz) to service_role;
grant execute on function public.answerer_digest_turn_off(uuid) to service_role;


-- ============================================================================
-- Migration 46: licence chosen for each uploaded file, with licence history
-- ============================================================================

-- Migration 20261217_46: licence chosen for each uploaded file (Dec 17, 2026).
-- Members choose one of four licences when they upload (default CC BY-NC 4.0). Existing files get CC BY-NC 4.0.
-- The owner may change the licence later; every licence a file has had stays in file_licence_history,
-- so a CC licence that was once given stays on record.
alter table public.file_posts add column if not exists licence text not null default 'cc-by-nc-4.0';
update public.file_posts set licence = 'cc-by-nc-4.0' where licence is null;
alter table public.file_posts drop constraint if exists file_posts_licence_check;
alter table public.file_posts add constraint file_posts_licence_check
  check (licence in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0'));

create table if not exists public.file_licence_history (
  id bigint generated always as identity primary key,
  file_post_id uuid not null references public.file_posts (id) on delete cascade,
  licence text not null check (licence in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0')),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists file_licence_history_post_idx on public.file_licence_history (file_post_id, changed_at);
alter table public.file_licence_history enable row level security;
-- The owner of the file (and reviewers) may read its history; nobody writes it except the trigger below.
drop policy if exists "owner reads own licence history" on public.file_licence_history;
create policy "owner reads own licence history" on public.file_licence_history
  for select using (
    exists (select 1 from public.file_posts p where p.id = file_post_id and p.author_id = auth.uid())
    or private.is_reviewer(auth.uid())
  );
revoke all on public.file_licence_history from anon, authenticated;
grant select on public.file_licence_history to authenticated;

create or replace function private.record_file_licence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.licence is distinct from old.licence then
    insert into public.file_licence_history (file_post_id, licence, changed_by)
    values (new.id, new.licence, coalesce(auth.uid(), new.author_id));
  end if;
  return new;
end;
$$;
revoke execute on function private.record_file_licence() from public, anon, authenticated;
drop trigger if exists file_posts_licence_history on public.file_posts;
create trigger file_posts_licence_history after insert or update of licence on public.file_posts
  for each row execute function private.record_file_licence();

-- Files that already exist: record their starting licence once.
insert into public.file_licence_history (file_post_id, licence, changed_by, changed_at)
select p.id, p.licence, p.author_id, p.created_at from public.file_posts p
 where not exists (select 1 from public.file_licence_history h where h.file_post_id = p.id);

-- The upload route (server only) passes the chosen licence when it creates the file post.
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean);
create or replace function public.create_file_post(
  p_author uuid, p_title text, p_description text, p_section text, p_media_type text,
  p_authorship text, p_remix_of uuid, p_made_with_ai boolean, p_licence text default 'cc-by-nc-4.0'
)
returns setof public.file_posts
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  if not private.can_participate(p_author) then
    raise exception 'This account cannot post right now.' using errcode = '42501';
  end if;
  if (select count(*) from public.file_posts where author_id = p_author and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can share up to 30 file posts a day. Please try again tomorrow.';
  end if;
  if p_licence is null or p_licence not in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0') then
    p_licence := 'cc-by-nc-4.0';
  end if;
  return query
  insert into public.file_posts (author_id, title, description, section, media_type, authorship, remix_of_post_id, made_with_ai, licence)
  values (p_author, p_title, p_description, p_section, p_media_type, p_authorship, p_remix_of, coalesce(p_made_with_ai, false), p_licence)
  returning *;
end;
$$;
revoke execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text) to service_role;


-- ============================================================================
-- Migration 47: private moderation standard and private checker log
-- ============================================================================

-- Migration 20261217_47: private moderation standard and private checker log (Dec 17, 2026).
-- The internal moderation standard is CONFIDENTIAL. Its text is NOT in this file and not anywhere in the
-- repository: it is loaded into private.moderation_standard by a separate SQL file kept outside git
-- (/home/box/projects/AOE-Hub/private/). If the table is empty, the checker uses its built-in safe fallback.
-- Both tables live in the private schema (not exposed by the API), have RLS on, no policies at all, and
-- are reachable only by the server (service role).
create table if not exists private.moderation_standard (
  id text primary key,
  version text not null,
  prompt text not null,
  updated_at timestamptz not null default now()
);
alter table private.moderation_standard enable row level security;
revoke all on private.moderation_standard from public, anon, authenticated;
grant select on private.moderation_standard to service_role;

-- Content decisions only: which item, what the checker decided, category, confidence, short internal reason
-- and the quoted evidence. No author identity and no inference about any person.
create table if not exists private.moderation_check_log (
  id bigint generated always as identity primary key,
  item_type text not null check (item_type in ('experience-post', 'comment', 'file')),
  item_id uuid not null,
  decision text not null check (decision in ('allow', 'flag', 'hide')),
  category text check (category is null or category in ('A', 'B', 'C', 'D', 'E', 'none')),
  confidence numeric(4, 3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  reason_internal text,
  evidence text,
  standard_version text,
  checked_at timestamptz not null default now()
);
create index if not exists moderation_check_log_item_idx on private.moderation_check_log (item_type, item_id);
alter table private.moderation_check_log enable row level security;
revoke all on private.moderation_check_log from public, anon, authenticated;
grant select, insert on private.moderation_check_log to service_role;

-- Server-only readers/writers (the API does not expose the private schema).
create or replace function public.moderation_standard_text()
returns table (version text, prompt text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query select s.version, s.prompt from private.moderation_standard s where s.id = 'current';
end;
$$;
revoke execute on function public.moderation_standard_text() from public, anon, authenticated;
grant execute on function public.moderation_standard_text() to service_role;

create or replace function public.moderation_log_decision(
  p_item_type text, p_item_id uuid, p_decision text, p_category text, p_confidence numeric,
  p_reason text, p_evidence text, p_version text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.require_server();
  insert into private.moderation_check_log (item_type, item_id, decision, category, confidence, reason_internal, evidence, standard_version)
  values (p_item_type, p_item_id, p_decision,
          case when p_category in ('A', 'B', 'C', 'D', 'E', 'none') then p_category end,
          case when p_confidence between 0 and 1 then round(p_confidence, 3) end,
          left(p_reason, 500), left(p_evidence, 500), left(p_version, 40));
end;
$$;
revoke execute on function public.moderation_log_decision(text, uuid, text, text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.moderation_log_decision(text, uuid, text, text, numeric, text, text, text) to service_role;

-- The checker now also checks new file posts (title and description).
alter table public.auto_checks drop constraint if exists auto_checks_item_type_check;
alter table public.auto_checks add constraint auto_checks_item_type_check
  check (item_type in ('experience-post', 'comment', 'file'));


-- ============================================================================
-- Migration 48: removal notices: neutral Terms wording with appeal route, spam-closed account notice, copyright notice copy for the author
-- ============================================================================

-- Migration 20261217_48: neutral removal notices and the appeal route (Dec 17, 2026).
-- A removed post, comment or file: the author is told it was removed under the AOEhub Terms of Use, how to
-- contact us, and how to appeal (reply or email within 6 months, Terms 8.3). The reason is no longer named.
-- An account closed by the Creator: the person gets a notice (they cannot sign in any more, so it is kept for
-- the record and for any later contact). Copyright removals keep the existing copyright flow.

create or replace function public.soft_delete_item(p_kind text, p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
  v_row jsonb;
  v_reason public.moderation_reasons;
  v_reports uuid[];
  v_report_type text;
  v_label text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'delete') then
    raise exception 'You are not allowed to delete this kind of item.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'delete' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  if p_kind = 'file' then
    select author_id, to_jsonb(t) into v_author, v_row from public.file_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'post' then
    select author_id, to_jsonb(t) into v_author, v_row from public.experience_posts t where id = p_id and deleted_at is null;
  else
    select author_id, to_jsonb(t) into v_author, v_row from public.comments t where id = p_id and deleted_at is null;
  end if;
  if v_row is null then raise exception 'That item does not exist or is already deleted.'; end if;

  -- No self-review: you may see reports about your own item but never act on it.
  if v_author = v_uid then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  if p_kind = 'file' then
    update public.file_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'file-post' and source_id = p_id;
  elsif p_kind = 'post' then
    update public.experience_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'experience-post' and source_id = p_id;
  else
    update public.comments set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
  end if;

  -- Reports about it are settled by this deletion; remember which, so undoing
  -- the deletion can reopen exactly those.
  perform private.clear_pins_for_item(p_kind, p_id);
  if p_kind = 'comment' then perform private.drop_kb_for_comment(p_id); end if;
  if p_kind = 'post' then perform private.drop_kb_answers_on_post(p_id); end if;
  v_report_type := case p_kind when 'file' then 'file' when 'post' then 'experience-post' else 'comment' end;
  select coalesce(array_agg(id), '{}') into v_reports
    from public.reports where target_type = v_report_type and target_id = p_id and status = 'open';
  update public.reports set status = 'resolved' where id = any (v_reports);

  perform private.log_activity(
    v_uid, 'delete', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row)
  );

  v_label := case p_kind when 'file' then 'file' when 'post' then 'post' else 'comment' end;
  insert into public.notifications (user_id, body, kind, data)
  values (
    v_author,
    'Your content was removed under the AOEhub Terms of Use. If you have questions, contact info@aoe.name. You may ask us to review this by replying to this message or emailing info@aoe.name within 6 months (Terms of Use, section 8.3).',
    'content-removed',
    jsonb_build_object('item_kind', p_kind, 'reason', p_reason)
  );
end;
$$;

-- Account closed by the Creator: neutral notice about repeated spam.
create or replace function public.set_account_status(p_user_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_old text;
  v_profile jsonb;
  v_prior bigint;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if p_status not in ('active', 'deleted') then raise exception 'Unknown status.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if p_status = 'deleted' and private.has_role(p_user_id, 'creator') then raise exception 'The Creator account cannot be deleted here.'; end if;

  select to_jsonb(p) into v_profile from public.profiles p where id = p_user_id;
  v_old := private.apply_account_status(v_uid, p_user_id, p_status, p_reason);
  if v_old = p_status then return; end if;

  if p_status = 'deleted' then
    perform private.log_activity(v_uid, 'delete-account', 'user', p_user_id, p_user_id, null,
                                 jsonb_build_object('from', v_old, 'by', 'creator', 'profile', v_profile));
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id,
            'Your account was closed under the AOEhub Terms of Use because of repeated spam. If you have questions, contact info@aoe.name. You may ask us to review this by replying to this message or emailing info@aoe.name within 6 months (Terms of Use, section 8.3).',
            'account-closed-spam', '{}'::jsonb);
  else
    -- Lifting a suspension or restoring a deleted account IS the undo of it.
    select l.id into v_prior from public.activity_log l
     where l.target_kind = 'user' and l.target_id = p_user_id and l.action in ('suspend', 'delete-account')
       and not exists (select 1 from public.activity_log u where u.undoes = l.id)
     order by l.id desc limit 1;
    if v_prior is not null then
      perform private.log_activity(v_uid, 'undo', 'user', p_user_id, p_user_id, null,
                                   jsonb_build_object('undid_action', (select action from public.activity_log where id = v_prior)), v_prior);
    else
      perform private.log_activity(v_uid, 'restore-account', 'user', p_user_id, p_user_id, null, jsonb_build_object('from', v_old));
    end if;
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id, case when v_old = 'suspended' then 'Your suspension was lifted. You can use your account again.'
                            else 'Your account was restored.' end,
            'account-restored', jsonb_build_object('from', v_old));
  end if;
end;
$$;

-- The author of an item hidden after a copyright notice can read a copy of that notice (the work named, the
-- address reported, and the claimant's name; never the claimant's email, address or phone).
create or replace function public.my_copyright_notice_copy(p_notice uuid)
returns table (claimant_name text, rights_holder text, original_work text, infringing_url text, received_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null then return; end if;
  return query
    select n.claimant_name, n.rights_holder, n.original_work, n.infringing_url, n.created_at
      from public.takedown_notices n
     where n.id = p_notice
       and exists (select 1 from public.notifications f
                    where f.user_id = auth.uid() and f.kind = 'copyright-removed' and f.data ->> 'notice_id' = p_notice::text);
end;
$$;
revoke execute on function public.my_copyright_notice_copy(uuid) from public, anon;
grant execute on function public.my_copyright_notice_copy(uuid) to authenticated;


-- ============================================================================
-- Migration 20261217_49: hide private columns and fix role_granted_body search_path (Dec 17, 2026).
-- ============================================================================

-- Migration 49 (Dec 17, 2026): hide a few private columns from visitors and members,
-- and give private.role_granted_body a fixed search_path.
--   * experience_posts.posted_by (which staff member posted as AOEhub),
--     deleted_by and deleted_reason
--   * moderation_reasons.note (internal notes)
--   * user_roles.granted_by (who granted a role)
-- A column revoke does nothing while the role has SELECT on the whole table, so
-- table SELECT is taken away and SELECT is given back on the other columns only.
-- The app reads posts with a named column list (never select("*")), and the
-- trash list comes from the security-definer function list_trash, so the app
-- keeps working. The server (service_role) is not changed.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

revoke select on public.experience_posts from anon, authenticated;
grant select (id, author_id, category, title, body, views, pinned, is_announcement, created_at,
              deleted_at, made_with_ai, board, buzz_kind, country, sources, is_ai, link_url, link_platform)
  on public.experience_posts to anon, authenticated;

revoke select on public.moderation_reasons from anon, authenticated;
grant select (code, label, level, applies_to, section, sort_order, active)
  on public.moderation_reasons to anon, authenticated;

revoke select on public.user_roles from anon, authenticated;
grant select (user_id, role, granted_at)
  on public.user_roles to anon, authenticated;

alter function private.role_granted_body(text, text) set search_path = public;

-- Check (expect f, f, f, f, f for the hidden columns and t for a public one):
-- select has_column_privilege('anon', 'public.experience_posts', 'posted_by', 'select'),
--        has_column_privilege('anon', 'public.experience_posts', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.experience_posts', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.moderation_reasons', 'note', 'select'),
--        has_column_privilege('anon', 'public.user_roles', 'granted_by', 'select'),
--        has_column_privilege('anon', 'public.experience_posts', 'body', 'select');


-- ============================================================================
-- Migration 20261217_50: hide comments and file_posts deleted_by/deleted_reason (Dec 17, 2026).
-- ============================================================================

-- Migration 50 (Dec 17, 2026): hide who deleted a comment or file, and why, from
-- visitors and members:
--   * comments.deleted_by, comments.deleted_reason
--   * file_posts.deleted_by, file_posts.deleted_reason
-- Same method as migration 49: a column revoke does nothing while the role has
-- SELECT on the whole table, so table SELECT is taken away and SELECT is given
-- back on the other columns only.
-- The app reads comments and file posts with a named column list (never
-- select("*")). The Creator's trash list comes from the security-definer
-- function list_trash, and uploads create file posts through the
-- security-definer function create_file_post on the server, so staff and
-- Creator views keep working. The server (service_role) is not changed.
-- DEPLOY THE NEW APP CODE BEFORE (OR WITH) THIS MIGRATION: the older code reads
-- these tables with select("*"), which is refused once this runs.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

revoke select on public.comments from anon, authenticated;
grant select (id, parent_type, parent_id, parent_comment_id, author_id, type, body, created_at, deleted_at)
  on public.comments to anon, authenticated;

revoke select on public.file_posts from anon, authenticated;
grant select (id, author_id, title, description, section, media_type, authorship, remix_of_post_id, views,
              changelog, created_at, updated_at, made_with_ai, deleted_at, licence)
  on public.file_posts to anon, authenticated;

-- Check (expect f for the four hidden columns and t for a public one):
-- select has_column_privilege('anon', 'public.comments', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.comments', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.file_posts', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.file_posts', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.file_posts', 'title', 'select');


-- ============================================================================
-- Migration 20261217_51: comment delete by author, report target check, appeal and dismiss messages (Dec 17, 2026).
-- ============================================================================

-- Migration 51 (Dec 17, 2026): tester's signed-in round, part 2.
--  (10) Authors can delete their own comments: delete_my_comment(id) moves the
--       comment to the trash (soft delete), the same way posts are kept when
--       they are reported. Only the author may do it.
--  (12) A report must point at something that exists: a trigger refuses a
--       report about a made-up file, post, comment, user or profile picture.
--  (14) file_copyright_appeal: a removal appeal about anything that is not the
--       member's own removed item gets one generic answer.
--       dismiss_report: a person who may not dismiss reports is refused before
--       the function says whether the report exists.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

-- (10) ------------------------------------------------------------------
create or replace function public.delete_my_comment(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
begin
  if v_uid is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  select author_id into v_author from public.comments where id = p_id and deleted_at is null;
  -- Same answer for "not there" and "not yours".
  if v_author is null or v_author <> v_uid then
    raise exception 'That is not yours.' using errcode = '42501';
  end if;
  -- Same rule as writing: an account that is suspended or restricted cannot act.
  if not private.can_participate(v_uid) then
    raise exception 'This account cannot do that right now.' using errcode = '42501';
  end if;
  update public.comments
     set deleted_at = now(), deleted_by = v_uid, deleted_reason = 'author-deleted'
   where id = p_id and author_id = v_uid and deleted_at is null;
  perform private.drop_kb_for_comment(p_id);
end;
$$;
revoke execute on function public.delete_my_comment(uuid) from public, anon;
grant execute on function public.delete_my_comment(uuid) to authenticated;

-- (12) ------------------------------------------------------------------
create or replace function private.report_target_exists()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ok boolean;
begin
  if new.target_type = 'file' then
    select exists (select 1 from public.file_posts where id = new.target_id) into v_ok;
  elsif new.target_type = 'experience-post' then
    select exists (select 1 from public.experience_posts where id = new.target_id) into v_ok;
  elsif new.target_type = 'comment' then
    select exists (select 1 from public.comments where id = new.target_id) into v_ok;
  elsif new.target_type in ('user', 'profile-picture') then
    select exists (select 1 from public.profiles where id = new.target_id) into v_ok;
  else
    v_ok := false;
  end if;
  if not v_ok then
    raise exception 'That item does not exist.' using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke execute on function private.report_target_exists() from public, anon, authenticated;
drop trigger if exists reports_target_exists on public.reports;
create trigger reports_target_exists
  before insert on public.reports
  for each row execute function private.report_target_exists();

-- (14) ------------------------------------------------------------------
create or replace function public.file_copyright_appeal(p_user uuid, p_subject text, p_subject_id uuid, p_message text)
returns jsonb
language plpgsql
security definer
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
    -- The ownership check is part of this lookup. Whatever the reason (no such
    -- notice, not removed, someone else's item), the answer is the same.
    select s.changed_at, s.notice_id into v_from, v_notice from public.content_states s
      join public.takedown_notices n on n.id = s.notice_id
     where s.notice_id = p_subject_id and s.state = 'removed' and s.target_type = n.target_type and s.target_id = n.target_id
       and private.item_author(case n.target_type when 'experience-post' then 'post' else n.target_type end, n.target_id) = p_user;
    if v_from is null then raise exception 'This appeal cannot be sent for that item.' using errcode = '22023'; end if;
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

create or replace function public.dismiss_report(p_report_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports;
  v_kind text;
  v_author uuid;
  v_reason public.moderation_reasons;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;

  -- Permission first: someone who may not dismiss any kind of report is refused
  -- before learning whether the report exists.
  if not (private.reviewer_can(v_uid, 'file', 'dismiss')
          or private.reviewer_can(v_uid, 'post', 'dismiss')
          or private.reviewer_can(v_uid, 'comment', 'dismiss')
          or private.reviewer_can(v_uid, 'user', 'dismiss')
          or private.reviewer_can(v_uid, 'picture', 'dismiss')) then
    raise exception 'You are not allowed to dismiss this kind of report.';
  end if;

  select * into v_report from public.reports where id = p_report_id and status = 'open';
  if not found then raise exception 'That report does not exist or is already settled.'; end if;

  v_kind := private.report_kind(v_report.target_type);
  if not private.reviewer_can(v_uid, v_kind, 'dismiss') then
    raise exception 'You are not allowed to dismiss this kind of report.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'dismiss' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  v_author := private.item_author(v_kind, v_report.target_id);
  if v_author = v_uid then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  update public.reports set status = 'dismissed' where id = p_report_id;

  perform private.log_activity(
    v_uid, 'dismiss-report', 'report', p_report_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'report_target_type', v_report.target_type,
                       'report_target_id', v_report.target_id, 'report_reason', v_report.reason)
  );
end;
$$;


-- ============================================================================
-- Migration 20261217_52: generic strike appeal message (Dec 17, 2026).
-- ============================================================================

-- Migration 52 (Dec 17, 2026): a strike appeal about a strike that is not the
-- member's own gets the same generic answer as a removal appeal, so the message
-- does not say whether the strike exists. Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.

CREATE OR REPLACE FUNCTION public.file_copyright_appeal(p_user uuid, p_subject text, p_subject_id uuid, p_message text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    if v_from is null then raise exception 'This appeal cannot be sent for that item.' using errcode = '22023'; end if;
  elsif p_subject = 'removal' then
    -- The ownership check is part of this lookup. Whatever the reason (no such
    -- notice, not removed, someone else's item), the answer is the same.
    select s.changed_at, s.notice_id into v_from, v_notice from public.content_states s
      join public.takedown_notices n on n.id = s.notice_id
     where s.notice_id = p_subject_id and s.state = 'removed' and s.target_type = n.target_type and s.target_id = n.target_id
       and private.item_author(case n.target_type when 'experience-post' then 'post' else n.target_type end, n.target_id) = p_user;
    if v_from is null then raise exception 'This appeal cannot be sent for that item.' using errcode = '22023'; end if;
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
$function$;


-- ============================================================================
-- Migration 20261217_53: only the person who pinned an item can unpin it (Dec 17, 2026).
-- ============================================================================

-- Migration 20261217_53: only the person who pinned an item can unpin it (Dec 17, 2026).
-- Before: migration 43 let the Creator unpin anyone's pin (when the Creator panel was unlocked).
-- Now: only the pinner can unpin their own pin. The Creator, reviewers and moderators have no override.
-- Unpinning everything on a board (no item id) still removes only the caller's own pins.
-- Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.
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
  else
    raise exception 'Only the person who pinned it can unpin it.';
  end if;
end;
$$;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;

-- The table itself has no insert, update or delete policy (only public select), so a member
-- cannot remove a pin directly through the API; pins change only through the two functions above.


-- ============================================================================
-- Migration 20261217_54: custom kind of Experience post (Dec 17, 2026).
-- ============================================================================

-- Migration 20261217_54: a "Custom" kind of Experience post (Dec 17, 2026).
-- Adds category 'custom' and a short custom_kind (1 to 30 characters, trimmed,
-- plain text: no < or >, no line breaks or control characters). custom_kind is
-- set exactly when category is 'custom'. The custom kind is checked by the same
-- blocked-links list as the other post text. Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.

alter table public.experience_posts add column if not exists custom_kind text;

alter table public.experience_posts drop constraint if exists experience_posts_category_check;
alter table public.experience_posts add constraint experience_posts_category_check
  check (category in ('philosophy', 'starting-out', 'milestones', 'struggles', 'curriculum-reviews', 'reflections', 'just-sharing', 'question', 'videos', 'custom'));

create or replace function private.clean_custom_kind()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.custom_kind is not null then
    new.custom_kind := btrim(regexp_replace(new.custom_kind, '\s+', ' ', 'g'));
    if new.custom_kind = '' then new.custom_kind := null; end if;
  end if;
  if new.category is distinct from 'custom' then new.custom_kind := null; end if;
  return new;
end;
$$;
revoke execute on function private.clean_custom_kind() from public, anon, authenticated;

drop trigger if exists experience_posts_clean_custom_kind on public.experience_posts;
create trigger experience_posts_clean_custom_kind before insert or update on public.experience_posts
  for each row execute function private.clean_custom_kind();

alter table public.experience_posts drop constraint if exists experience_posts_custom_kind_check;
alter table public.experience_posts add constraint experience_posts_custom_kind_check
  check (
    (category = 'custom' and custom_kind is not null
      and char_length(custom_kind) between 1 and 30
      and custom_kind = btrim(custom_kind)
      and custom_kind !~ '[<>[:cntrl:]]')
    or (category is distinct from 'custom' and custom_kind is null)
  );

-- Members may write the custom kind when they create a post; everyone may read it.
grant insert (custom_kind) on public.experience_posts to authenticated;
grant select (custom_kind) on public.experience_posts to anon, authenticated;

-- Blocked-links check also reads the custom kind.
create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind']
    when 'comments' then array['body']
    when 'file_posts' then array['title', 'description', 'changelog']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;


-- ============================================================================
-- Migration 20261217_55: formatted (HTML) text from the new editor (Dec 17, 2026).
-- ============================================================================

-- Migration 20261217_55: formatted (HTML) text from the new editor (Dec 17, 2026).
-- Experience posts, Buzzora news and announcements live in experience_posts (body); file
-- descriptions live in file_posts (description). Each gets an HTML copy and a format flag:
--   *_format 'markdown' (default, every old row) -> shown from the plain column with RichText, as before
--   *_format 'html'                             -> shown from *_html (cleaned on the server)
-- The plain columns stay filled (made from the HTML on the server), so moderation, translation,
-- search, previews and the blocked-links check keep working unchanged.
-- Members get NO insert or update right on the HTML columns: only the hub's server (service role),
-- after cleaning the HTML, writes them. A trigger refuses an HTML change from a member's session too.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

alter table public.experience_posts add column if not exists body_html text;
alter table public.experience_posts add column if not exists body_format text not null default 'markdown';
alter table public.file_posts add column if not exists description_html text;
alter table public.file_posts add column if not exists description_format text not null default 'markdown';

alter table public.experience_posts drop constraint if exists experience_posts_body_format_check;
alter table public.experience_posts add constraint experience_posts_body_format_check
  check (body_format in ('markdown', 'html') and ((body_format = 'html') = (body_html is not null)));
alter table public.experience_posts drop constraint if exists experience_posts_body_html_len;
alter table public.experience_posts add constraint experience_posts_body_html_len
  check (body_html is null or char_length(body_html) between 1 and 100000);

alter table public.file_posts drop constraint if exists file_posts_description_format_check;
alter table public.file_posts add constraint file_posts_description_format_check
  check (description_format in ('markdown', 'html') and ((description_format = 'html') = (description_html is not null)));
alter table public.file_posts drop constraint if exists file_posts_description_html_len;
alter table public.file_posts add constraint file_posts_description_html_len
  check (description_html is null or char_length(description_html) between 1 and 100000);

-- Everyone may read them (the pages clean the HTML again before showing it).
grant select (body_html, body_format) on public.experience_posts to anon, authenticated;
grant select (description_html, description_format) on public.file_posts to anon, authenticated;
-- No write rights for members (no insert or update grant on these columns), stated plainly:
revoke insert (body_html, body_format), update (body_html, body_format) on public.experience_posts from anon, authenticated;
revoke insert (description_html, description_format), update (description_html, description_format) on public.file_posts from anon, authenticated;

-- Second lock: even through a database function run for a member, the HTML can only be set by
-- the hub's server (service role, or no signed-in session at all, as in server jobs).
create or replace function private.html_only_from_server()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_changed boolean;
begin
  if tg_table_name = 'experience_posts' then
    v_changed := case when tg_op = 'INSERT' then new.body_html is not null or new.body_format <> 'markdown'
                      else new.body_html is distinct from old.body_html or new.body_format is distinct from old.body_format end;
  else
    v_changed := case when tg_op = 'INSERT' then new.description_html is not null or new.description_format <> 'markdown'
                      else new.description_html is distinct from old.description_html or new.description_format is distinct from old.description_format end;
  end if;
  if v_changed and v_role in ('anon', 'authenticated') then
    raise exception 'Formatted text can only be saved through the hub.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.html_only_from_server() from public, anon, authenticated;

drop trigger if exists experience_posts_html_only_from_server on public.experience_posts;
create trigger experience_posts_html_only_from_server before insert or update on public.experience_posts
  for each row execute function private.html_only_from_server();
drop trigger if exists file_posts_html_only_from_server on public.file_posts;
create trigger file_posts_html_only_from_server before insert or update on public.file_posts
  for each row execute function private.html_only_from_server();

-- Blocked-links check also reads the HTML (link addresses live in href).
create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind', 'body_html']
    when 'comments' then array['body']
    when 'file_posts' then array['title', 'description', 'changelog', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ============================================================================
-- Migration 57: Rich-text HTML comments and author comment editing
-- ============================================================================

-- Migration 20261218_57: rich-text HTML comments and author comment editing (Dec 18, 2026).
-- Mirrors migration 55 for public.comments:
--   * body_format 'markdown' (default, every old comment) -> shown from body with RichText
--   * body_format 'html'                                  -> shown from body_html (cleaned on the server)
--   * updated_at tracks when the author edited a comment or reply.
-- Plain text stays in body so translation, moderation, search, and blocked-links checks keep working.
-- Members can update their own active comments' body/updated_at via RLS (active & not restricted),
-- while body_html and body_format remain server-only (revoked column grants + trigger guard).
-- Blocked-links trigger also checks comments.body_html.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

alter table public.comments add column if not exists body_html text;
alter table public.comments add column if not exists body_format text not null default 'markdown';
alter table public.comments add column if not exists updated_at timestamptz;

alter table public.comments drop constraint if exists comments_body_format_check;
alter table public.comments add constraint comments_body_format_check
  check (body_format in ('markdown', 'html') and ((body_format = 'html') = (body_html is not null)));
alter table public.comments drop constraint if exists comments_body_html_len;
alter table public.comments add constraint comments_body_html_len
  check (body_html is null or char_length(body_html) between 1 and 50000);

grant select (body_html, body_format, updated_at) on public.comments to anon, authenticated;
grant update (body, updated_at) on public.comments to authenticated;
revoke insert (body_html, body_format, updated_at), update (body_html, body_format) on public.comments from anon, authenticated;

drop policy if exists "authors can edit own comments" on public.comments;
create policy "authors can edit own comments" on public.comments
  for update
  using (auth.uid() = author_id and deleted_at is null and private.can_participate(auth.uid()))
  with check (auth.uid() = author_id and deleted_at is null and private.can_participate(auth.uid()));

create or replace function private.html_only_from_server()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_changed boolean;
begin
  if tg_table_name in ('experience_posts', 'comments') then
    v_changed := case when tg_op = 'INSERT' then new.body_html is not null or new.body_format <> 'markdown'
                      else new.body_html is distinct from old.body_html or new.body_format is distinct from old.body_format end;
  else
    v_changed := case when tg_op = 'INSERT' then new.description_html is not null or new.description_format <> 'markdown'
                      else new.description_html is distinct from old.description_html or new.description_format is distinct from old.description_format end;
  end if;
  if v_changed and v_role in ('anon', 'authenticated') then
    raise exception 'Formatted text can only be saved through the hub.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.html_only_from_server() from public, anon, authenticated;

drop trigger if exists comments_html_only_from_server on public.comments;
create trigger comments_html_only_from_server before insert or update on public.comments
  for each row execute function private.html_only_from_server();

create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind', 'body_html']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'changelog', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ============================================================================
-- Migration 58: report notifications (Open/Done sync & Deacon scope) + daily email
-- ============================================================================

-- Migration 20261218_58: In-app report notifications (with Open/Done sync & Deacon scope)
-- and daily unresolved-reports email recipients RPC.
--
-- Rules:
--   1. Every submitted report notifies Creator, Watchers, and Deacons
--      (Deacons receive posts, comments, and profile pictures ONLY — never files or accounts).
--   2. Each report notification carries report_status ('open' | 'done') in data and body,
--      and stays automatically in sync whenever public.reports.status changes
--      (resolved, dismissed, or reopened on undo).
--   3. public.staff_report_email_targets() is service_role-only for the daily cron email.

create index if not exists notifications_report_id_idx
  on public.notifications ((data ->> 'report_id'))
  where kind = 'report-filed';

create or replace function private.notify_report_filed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := private.report_kind(new.target_type);
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then 'Open' else 'Done' end;
  v_urgent boolean := coalesce(new.urgent, false);
  v_body text := format(
    '%s (%s): a %s was reported (%s).',
    case when v_urgent then 'Urgent report' else 'New report' end,
    v_status_label,
    v_kind,
    new.reason
  );
  v_data jsonb := jsonb_build_object(
    'report_id', new.id,
    'target_type', new.target_type,
    'item_kind', v_kind,
    'reason', new.reason,
    'urgent', v_urgent,
    'report_status', v_status
  );
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id, v_body, 'report-filed', v_data
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
   where p.account_status = 'active'
     and (
       r.role in ('creator', 'watcher')
       or (r.role = 'deacon' and new.target_type in ('experience-post', 'comment', 'profile-picture'))
     );
  return new;
end;
$$;
revoke execute on function private.notify_report_filed() from public, anon, authenticated;

-- Replace the older urgent-only trigger so urgent reports produce one unified report-filed
-- notification (with urgent: true and Open/Done status) instead of duplicates for the Creator.
drop trigger if exists reports_urgent_notify on public.reports;
drop trigger if exists reports_filed_notify on public.reports;
create trigger reports_filed_notify
  after insert on public.reports
  for each row execute function private.notify_report_filed();

create or replace function private.sync_report_notification_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then '(Open)' else '(Done)' end;
begin
  update public.notifications
     set data = jsonb_set(coalesce(data, '{}'::jsonb), '{report_status}', to_jsonb(v_status), true),
         body = regexp_replace(body, '\((Open|Done)\)', v_status_label)
   where kind = 'report-filed'
     and data ->> 'report_id' = new.id::text;
  return new;
end;
$$;
revoke execute on function private.sync_report_notification_status() from public, anon, authenticated;

drop trigger if exists reports_status_sync_notify on public.reports;
create trigger reports_status_sync_notify
  after update of status on public.reports
  for each row
  when (old.status is distinct from new.status)
  execute function private.sync_report_notification_status();

-- Active staff recipients for the daily unresolved-reports email (service_role only).
-- Returns each staff member once with their highest reviewer role (creator > watcher > deacon).
create or replace function public.staff_report_email_targets()
returns table (user_id uuid, email text, language text, top_role text)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (p.id)
         p.id as user_id,
         u.email::text as email,
         p.language as language,
         r.role as top_role
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
    join auth.users u on u.id = p.id
   where r.role in ('creator', 'watcher', 'deacon')
     and p.account_status = 'active'
     and u.email is not null
     and u.email_confirmed_at is not null
   order by p.id,
            case r.role when 'creator' then 1 when 'watcher' then 2 else 3 end;
$$;
revoke execute on function public.staff_report_email_targets() from public, anon, authenticated;
grant execute on function public.staff_report_email_targets() to service_role;

-- ============================================================================
-- Migration 59: link safety (https-only, shorteners, feed-source blocklist sync)
-- ============================================================================

-- Migration 20261218_59: Free link-safety upgrade (https:// only, URL shorteners blocked,
-- and source-tagged public phishing/malware feed sync into public.blocked_links).
--
-- Rules:
--   1. public.blocked_links gets a source column ('manual' | 'urlhaus' | 'openphish'), default 'manual'.
--   2. private.refuse_blocked_links() rejects:
--        - plain http:// links (while keeping mailto: and https:// allowed)
--        - common opaque URL shorteners (bit.ly, tinyurl.com, t.co, etc.)
--        - any domain/URL in public.blocked_links (manual or synced feed)
--   3. public.sync_blocked_links_feed(p_source, p_domains, p_reason) is service_role-only,
--      replaces ONLY stale rows for that feed source, and NEVER touches or overwrites 'manual' rows.

alter table public.blocked_links
  add column if not exists source text not null default 'manual';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.blocked_links'::regclass
       and conname = 'blocked_links_source_check'
  ) then
    alter table public.blocked_links
      add constraint blocked_links_source_check
      check (source in ('manual', 'urlhaus', 'openphish'));
  end if;
end $$;

create index if not exists blocked_links_source_idx on public.blocked_links (source);

create or replace function private.shortener_in(p_text text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_shorteners constant text[] := array[
    'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly',
    'cutt.ly', 'rb.gy', 'shorturl.at', 'rebrand.ly', 'tiny.cc', 'v.gd',
    'bit.do', 's.id', 'lnkd.in', 't.ly', 'clck.ru', 'adf.ly', 'short.io',
    'bl.ink', 'snip.ly'
  ];
  v_link text;
  v_host text;
  v_s text;
begin
  if p_text is null or p_text = '' then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_host := split_part(split_part(v_link, '/', 1), ':', 1);
    foreach v_s in array v_shorteners loop
      if v_host = v_s or right(v_host, char_length(v_s) + 1) = '.' || v_s then
        return v_s;
      end if;
    end loop;
  end loop;
  return null;
end;
$$;
revoke execute on function private.shortener_in(text) from public, anon, authenticated;

create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text := '';
  v_old_text text := '';
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'body_html', 'link_url']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;

  -- 1. Reject plain http:// links (https:// and mailto: remain allowed).
  if v_text ~* 'http://[^\s<>"'')\]]+' then
    raise exception 'Only https:// links are allowed here. Please change http:// to https://.' using errcode = 'P0001';
  end if;

  -- 2. Reject common opaque URL shorteners.
  if private.shortener_in(v_text) is not null then
    raise exception 'Shortened links are not allowed here. Please paste the full https:// link.' using errcode = 'P0001';
  end if;

  -- 3. Reject any domain or URL on the hub's block list (manual or synced feeds).
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;
revoke execute on function private.refuse_blocked_links() from public, anon, authenticated;

-- Sync one public threat feed ('urlhaus' or 'openphish') into public.blocked_links.
-- Replaces ONLY stale rows for p_source, never touches or overwrites 'manual' entries or other feeds.
create or replace function public.sync_blocked_links_feed(
  p_source text,
  p_domains text[],
  p_reason text default 'Public phishing/malware blocklist feed'
)
returns table (inserted_count integer, removed_count integer, total_source_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then
    v_reason := 'Public phishing/malware blocklist feed';
  end if;

  select coalesce(array_agg(distinct d), array[]::text[])
    into v_clean
    from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
    cross join lateral (select private.normalize_link(val) as d) n
   where d is not null
     and char_length(d) between 3 and 253
     and d !~ '\s'
     and d !~ '/'
     and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$';

  -- Guard: never wipe a feed if caller accidentally passed an empty list.
  if coalesce(array_length(v_clean, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links where source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links
   where source = p_source
     and not (pattern = any(v_clean));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source
    from unnest(v_clean) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  select count(*) into v_total from public.blocked_links where source = p_source;
  return query select v_inserted, v_removed, v_total;
end;
$$;
revoke execute on function public.sync_blocked_links_feed(text, text[], text) from public, anon, authenticated;
grant execute on function public.sync_blocked_links_feed(text, text[], text) to service_role;

-- ============================================================================
-- Migration 61 & 62 (Dec 19, 2026)
-- ============================================================================

-- Migration 20261219_61: Self-follow DB guard + follow counters + redesigned/custom avatar rings
-- Idempotent (safe to run multiple times).

-- 1. Self-follow DB guard: remove any accidental self-follow rows, enforce CHECK + RLS.
delete from public.follows where follower_id = followee_id;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.follows'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%follower_id <> followee_id%'
  ) then
    alter table public.follows
      add constraint follows_no_self_follow check (follower_id <> followee_id);
  end if;
end;
$$;

drop policy if exists "users manage their own follows" on public.follows;
create policy "users manage their own follows" on public.follows
  for all
  using (auth.uid() = follower_id)
  with check (auth.uid() = follower_id and follower_id <> followee_id);

-- Keep profiles.followers_count and profiles.following_count in sync with public.follows.
create or replace function private.sync_follow_counts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles set following_count = following_count + 1 where id = new.follower_id;
    update public.profiles set followers_count = followers_count + 1 where id = new.followee_id;
    return new;
  elsif tg_op = 'DELETE' then
    update public.profiles set following_count = greatest(0, following_count - 1) where id = old.follower_id;
    update public.profiles set followers_count = greatest(0, followers_count - 1) where id = old.followee_id;
    return old;
  end if;
  return null;
end;
$$;
revoke execute on function private.sync_follow_counts() from public, anon, authenticated;

drop trigger if exists follows_sync_counts on public.follows;
create trigger follows_sync_counts
  after insert or delete on public.follows
  for each row execute function private.sync_follow_counts();

-- 2. Redesigned avatar rings + custom uploaded avatar ring support.
alter table public.profiles add column if not exists avatar_ring_path text;

grant select (avatar_ring_path) on public.profiles to anon, authenticated;

alter table public.profiles drop constraint if exists profiles_profile_frame_check;
alter table public.profiles add constraint profiles_profile_frame_check
  check (profile_frame in ('none', 'gold', 'leaf', 'sky', 'double', 'rose', 'aurora', 'custom'));

-- Update remove_profile_picture so moderation can remove BOTH reported profile pictures
-- and custom avatar rings. Returns all removed R2 paths separated by '|' (empty string if none).
create or replace function public.remove_profile_picture(p_user_id uuid, p_report_id uuid)
returns text
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports;
  v_old_avatar text;
  v_old_ring text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'picture', 'delete') then raise exception 'You are not allowed to do this.'; end if;
  if p_user_id = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;
  select * into v_report from public.reports where id = p_report_id and status = 'open' and target_type = 'profile-picture' and target_id = p_user_id;
  if not found then raise exception 'That report does not exist or is already settled.'; end if;

  select avatar_path, avatar_ring_path into v_old_avatar, v_old_ring from public.profiles where id = p_user_id;
  update public.profiles
     set avatar_path = null,
         avatar_ring_path = null,
         profile_frame = case when profile_frame = 'custom' then 'none' else profile_frame end
   where id = p_user_id;
  update public.reports set status = 'resolved' where target_type = 'profile-picture' and target_id = p_user_id and status = 'open';
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id,
          'Please change your profile picture. It broke the hub''s content policy: No graphic, sexual, or adult content. We removed it, and you can choose a new one in your profile.',
          'profile-picture-removed', '{}'::jsonb);
  perform private.log_activity(v_uid, 'picture-removed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('report_id', p_report_id));
  return nullif(concat_ws('|', nullif(v_old_avatar, ''), nullif(v_old_ring, '')), '');
end;
$$;


-- Migration 20261219_62: Upload lifecycle (no orphan posts + defer one-time lift) & Report dedupe + self-report DB guard
-- Idempotent (safe to run multiple times).

-- 1. Incomplete upload posts stay hidden until /api/upload/complete succeeds.
alter table public.file_posts
  add column if not exists upload_status text not null default 'ready';

alter table public.file_posts drop constraint if exists file_posts_upload_status_check;
alter table public.file_posts add constraint file_posts_upload_status_check
  check (upload_status in ('uploading', 'ready'));

alter table public.file_posts
  add column if not exists uses_one_time_lift boolean not null default false;

create index if not exists file_posts_upload_status_idx
  on public.file_posts (upload_status, created_at)
  where upload_status = 'uploading';

-- Update public read policy so incomplete uploads are visible only to their author.
drop policy if exists "file posts are publicly readable" on public.file_posts;
create policy "file posts are publicly readable" on public.file_posts
  for select
  using (
    deleted_at is null
    and private.author_is_active(author_id)
    and (upload_status = 'ready' or auth.uid() = author_id)
  );

-- Update create_file_post to accept upload_status and uses_one_time_lift (with safe defaults).
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text);
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean);
create or replace function public.create_file_post(
  p_author uuid,
  p_title text,
  p_description text,
  p_section text,
  p_media_type text,
  p_authorship text,
  p_remix_of uuid,
  p_made_with_ai boolean,
  p_licence text default 'cc-by-nc-4.0',
  p_upload_status text default 'ready',
  p_uses_one_time_lift boolean default false
)
returns setof public.file_posts
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_status text := case when p_upload_status = 'uploading' then 'uploading' else 'ready' end;
begin
  perform private.require_server();
  if not private.can_participate(p_author) then
    raise exception 'This account cannot post right now.' using errcode = '42501';
  end if;
  if (select count(*) from public.file_posts where author_id = p_author and upload_status = 'ready' and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can share up to 30 file posts a day. Please try again tomorrow.';
  end if;
  if p_licence is null or p_licence not in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0') then
    p_licence := 'cc-by-nc-4.0';
  end if;
  return query
  insert into public.file_posts (
    author_id, title, description, section, media_type, authorship, remix_of_post_id,
    made_with_ai, licence, upload_status, uses_one_time_lift
  )
  values (
    p_author, p_title, p_description, p_section, p_media_type, p_authorship, p_remix_of,
    coalesce(p_made_with_ai, false), p_licence, v_status, coalesce(p_uses_one_time_lift, false)
  )
  returning *;
end;
$$;
revoke execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean) from public, anon, authenticated;
grant execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean) to service_role;

-- Server-only cleanup of stale abandoned upload posts (older than p_max_age).
-- Returns deleted staging keys and multipart upload ids so cron can also purge R2 staging.
create or replace function public.purge_abandoned_uploads(p_max_age interval default interval '4 hours')
returns table (
  post_id uuid,
  author_id uuid,
  staging_key text,
  multipart_upload_id text,
  size_bytes bigint
)
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  with stale as (
    select fp.id, fp.author_id
      from public.file_posts fp
     where fp.upload_status = 'uploading'
       and fp.created_at < now() - p_max_age
  ),
  assets as (
    select fa.file_post_id, s.author_id, fa.staging_key, fa.multipart_upload_id, coalesce(fa.size_bytes, 0)::bigint as size_bytes
      from public.file_assets fa
      join stale s on s.id = fa.file_post_id
  ),
  removed as (
    delete from public.file_posts fp
     using stale s
     where fp.id = s.id
    returning fp.id
  )
  select s.id as post_id,
         s.author_id,
         a.staging_key,
         a.multipart_upload_id,
         coalesce(a.size_bytes, 0)::bigint as size_bytes
    from stale s
    left join assets a on a.file_post_id = s.id;
end;
$$;
revoke execute on function public.purge_abandoned_uploads(interval) from public, anon, authenticated;
grant execute on function public.purge_abandoned_uploads(interval) to service_role;

-- 2. Deduplicate open reports per (reported_by, target_type, target_id) + block self-reports in DB.
with ranked as (
  select id,
         row_number() over (partition by reported_by, target_type, target_id order by created_at asc, id asc) as rn
    from public.reports
   where status = 'open'
     and reported_by is not null
)
update public.reports r
   set status = 'dismissed'
  from ranked
 where r.id = ranked.id
   and ranked.rn > 1;

create unique index if not exists reports_open_unique_idx
  on public.reports (reported_by, target_type, target_id)
  where status = 'open' and reported_by is not null;

create or replace function private.block_self_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if new.reported_by is null then
    return new;
  end if;

  if new.target_type in ('user', 'profile-picture') then
    v_owner := new.target_id;
  elsif new.target_type = 'experience-post' then
    select author_id into v_owner from public.experience_posts where id = new.target_id;
  elsif new.target_type = 'file' then
    select author_id into v_owner from public.file_posts where id = new.target_id;
  elsif new.target_type = 'comment' then
    select author_id into v_owner from public.comments where id = new.target_id;
  end if;

  if v_owner is not null and v_owner = new.reported_by then
    raise exception 'You cannot report your own content.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;
revoke execute on function private.block_self_report() from public, anon, authenticated;

drop trigger if exists reports_block_self_report on public.reports;
create trigger reports_block_self_report
  before insert on public.reports
  for each row execute function private.block_self_report();


-- Migration 63: Media placement (left/right/center text wrap), comment notifications
-- (Experience, Files, Buzzora — excluding self-comments), file post replacement updates/changelog,
-- and external link hosts for >50 MB Choice 2 (Google Drive, Dropbox, MEGA; GitHub already present).
-- Fully idempotent; safe to run multiple times.

-- 1. Word/Pages-style image placement on post_media ('center' | 'left' | 'right')
alter table public.post_media
  add column if not exists placement text not null default 'center';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'post_media_placement_check'
      and conrelid = 'public.post_media'::regclass
  ) then
    alter table public.post_media
      add constraint post_media_placement_check
      check (placement in ('center', 'left', 'right'));
  end if;
end $$;

-- 2. Comment notifications to post/file/Buzzora owner (excluding self-comments)
create or replace function private.notify_comment_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_title text;
  v_board text;
  v_href text;
  v_target_kind text;
  v_target_label text;
  v_commenter text;
begin
  if new.parent_type = 'file' then
    select author_id, title
      into v_owner, v_title
      from public.file_posts
      where id = new.parent_id;
    v_href := '/files/' || new.parent_id::text;
    v_target_kind := 'file';
    v_target_label := 'file';
  elsif new.parent_type = 'experience-post' then
    select case when board = 'buzzora' then posted_by else author_id end, title, board
      into v_owner, v_title, v_board
      from public.experience_posts
      where id = new.parent_id;
    if v_board = 'buzzora' then
      v_href := '/buzzora/' || new.parent_id::text;
      v_target_kind := 'buzzora';
      v_target_label := 'Buzzora post';
    else
      v_href := '/experience/' || new.parent_id::text;
      v_target_kind := 'post';
      v_target_label := 'post';
    end if;
  else
    return new;
  end if;

  if v_owner is null or v_owner = new.author_id then
    return new;
  end if;

  select coalesce(nullif(btrim(display_name), ''), nullif(btrim(name), ''), 'Someone')
    into v_commenter
    from public.profiles
    where id = new.author_id;
  v_commenter := coalesce(v_commenter, 'Someone');

  insert into public.notifications (user_id, body, kind, data)
  values (
    v_owner,
    v_commenter || ' commented on your ' || v_target_label ||
      case when coalesce(btrim(v_title), '') <> '' then ': "' || left(btrim(v_title), 80) || '"' else '.' end,
    'new-comment',
    jsonb_build_object(
      'commenter_name', v_commenter,
      'target_kind', v_target_kind,
      'target_id', new.parent_id,
      'comment_id', new.id,
      'title', left(coalesce(btrim(v_title), ''), 120),
      'href', v_href
    )
  );
  return new;
end;
$$;

drop trigger if exists comments_notify_owner on public.comments;
create trigger comments_notify_owner
  after insert on public.comments
  for each row execute function private.notify_comment_owner();

-- 3. File post replacement updates / changelog & asset replacement link
alter table public.file_assets
  add column if not exists replaces_asset_id uuid references public.file_assets(id) on delete set null;

create table if not exists public.file_post_updates (
  id uuid primary key default gen_random_uuid(),
  file_post_id uuid not null references public.file_posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  note text not null check (char_length(btrim(note)) between 1 and 2000),
  version text check (version is null or char_length(btrim(version)) <= 60),
  update_date date,
  old_file_name text,
  new_file_name text,
  created_at timestamptz not null default now()
);

create index if not exists file_post_updates_post_idx
  on public.file_post_updates (file_post_id, created_at desc);

alter table public.file_post_updates enable row level security;

drop policy if exists "file post updates are readable with their post" on public.file_post_updates;
create policy "file post updates are readable with their post"
  on public.file_post_updates for select
  using (
    exists (
      select 1 from public.file_posts fp
      where fp.id = file_post_updates.file_post_id
    )
  );

drop policy if exists "authors can record file post updates" on public.file_post_updates;
create policy "authors can record file post updates"
  on public.file_post_updates for insert
  to authenticated
  with check (
    auth.uid() = author_id
    and exists (
      select 1 from public.file_posts fp
      where fp.id = file_post_updates.file_post_id
        and fp.author_id = auth.uid()
    )
  );

grant select on public.file_post_updates to anon, authenticated;
grant insert on public.file_post_updates to authenticated;
grant all on public.file_post_updates to service_role;

-- 4. External link hosts for >50 MB Choice 2 (Google Drive, Dropbox, MEGA; GitHub already present)
insert into public.approved_link_hosts (host, name, active) values
  ('drive.google.com', 'Google Drive', true),
  ('dropbox.com', 'Dropbox', true),
  ('mega.nz', 'MEGA', true)
on conflict (host) do update set active = true;

-- Migration 64: QA fixes for 010eeee (Dec 19, 2026)
--   1. Column-level SELECT grant audit & fix: grant SELECT (upload_status) on public.file_posts
--      to anon, authenticated (missed when mig 62 added upload_status after mig 50 revoked table-level SELECT),
--      and idempotently re-ensure public column grants from migs 54-61 on partial-select tables.
--   2. Link safety: block common open-redirect wrappers (google.com/url, l.facebook.com, youtube.com/redirect, etc.),
--      restore Buzzora sources & custom_kind and file_posts.changelog in private.refuse_blocked_links()
--      (dropped in mig 59), and attach link-safety trigger to public.file_post_updates (note).
--   3. Dedupe comment + reply notifications in private.notify_comment_owner() so replying to a
--      post/file owner's own comment sends 1 notification (comment-reply), not 2.
-- Fully idempotent; safe to run multiple times.

-- 1. Column-level SELECT grants on partial-select tables
grant select (upload_status, description_html, description_format) on public.file_posts to anon, authenticated;
grant select (custom_kind, body_html, body_format) on public.experience_posts to anon, authenticated;
grant select (avatar_ring_path) on public.profiles to anon, authenticated;
grant select (body_html, body_format, updated_at) on public.comments to anon, authenticated;

-- 2. Open-redirect wrapper detection (normal paths like google.com/drive or youtube.com/watch remain allowed)
create or replace function private.redirector_in(p_text text)
returns text
language plpgsql
immutable
as $$
declare
  v_host_only constant text[] := array[
    'out.reddit.com', 'exit.sc', 'href.li', 'dereferer.me', 'anonym.to',
    'l.facebook.com', 'lm.facebook.com', 'l.instagram.com', 'l.messenger.com'
  ];
  v_host_paths constant text[] := array[
    'google.com/url',
    'youtube.com/redirect',
    'facebook.com/l.php',
    'vk.com/away.php',
    't.umblr.com/redirect',
    'steamcommunity.com/linkfilter',
    'slack-redir.net/link',
    'bing.com/ck/a',
    'duckduckgo.com/l/'
  ];
  v_link text;
  v_host text;
  v_path text;
  v_slash integer;
  v_h text;
  v_hp text;
  v_req_host text;
  v_req_path text;
begin
  if p_text is null or p_text = '' then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_slash := strpos(v_link, '/');
    if v_slash > 0 then
      v_host := split_part(left(v_link, v_slash - 1), ':', 1);
      v_path := substr(v_link, v_slash);
    else
      v_host := split_part(v_link, ':', 1);
      v_path := '';
    end if;

    foreach v_h in array v_host_only loop
      if v_host = v_h or right(v_host, char_length(v_h) + 1) = '.' || v_h then
        return v_h;
      end if;
    end loop;

    if v_path <> '' then
      foreach v_hp in array v_host_paths loop
        v_req_host := split_part(v_hp, '/', 1);
        v_req_path := substr(v_hp, strpos(v_hp, '/'));
        if (v_host = v_req_host or right(v_host, char_length(v_req_host) + 1) = '.' || v_req_host)
           and (
             v_path = v_req_path
             or left(v_path, char_length(v_req_path) + 1) = v_req_path || '?'
             or left(v_path, char_length(v_req_path) + 1) = v_req_path || '/'
             or (right(v_req_path, 1) = '/' and left(v_path, char_length(v_req_path)) = v_req_path)
           ) then
          return v_hp;
        end if;
      end loop;
    end if;
  end loop;
  return null;
end;
$$;
revoke execute on function private.redirector_in(text) from public, anon, authenticated;

-- Restore Buzzora sources & custom_kind, file_posts.changelog, and add file_post_updates.note
create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text := '';
  v_old_text text := '';
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'body_html', 'link_url', 'sources', 'custom_kind']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'description_html', 'changelog']
    when 'file_assets' then array['link_url']
    when 'file_post_updates' then array['note']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;

  -- 1. Reject plain http:// links (https:// and mailto: remain allowed).
  if v_text ~* 'http://[^\s<>"'')\]]+' then
    raise exception 'Only https:// links are allowed here. Please change http:// to https://.' using errcode = 'P0001';
  end if;

  -- 2. Reject common opaque URL shorteners.
  if private.shortener_in(v_text) is not null then
    raise exception 'Shortened links are not allowed here. Please paste the full https:// link.' using errcode = 'P0001';
  end if;

  -- 3. Reject common open-redirect wrappers.
  if private.redirector_in(v_text) is not null then
    raise exception 'Redirect links are not allowed here. Please paste the direct https:// destination link.' using errcode = 'P0001';
  end if;

  -- 4. Reject any domain or URL on the hub's block list (manual or synced feeds).
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists file_post_updates_refuse_blocked_links on public.file_post_updates;
create trigger file_post_updates_refuse_blocked_links
  before insert or update on public.file_post_updates
  for each row execute function private.refuse_blocked_links();

-- 3. Dedupe comment + reply (and question-answered) notifications to post/file/Buzzora owner
create or replace function private.notify_comment_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_title text;
  v_board text;
  v_category text;
  v_href text;
  v_target_kind text;
  v_target_label text;
  v_commenter text;
  v_parent_comment_author uuid;
begin
  if new.parent_type = 'file' then
    select author_id, title
      into v_owner, v_title
      from public.file_posts
      where id = new.parent_id;
    v_href := '/files/' || new.parent_id::text;
    v_target_kind := 'file';
    v_target_label := 'file';
  elsif new.parent_type = 'experience-post' then
    select case when board = 'buzzora' then posted_by else author_id end, title, board, category
      into v_owner, v_title, v_board, v_category
      from public.experience_posts
      where id = new.parent_id;
    if v_board = 'buzzora' then
      v_href := '/buzzora/' || new.parent_id::text;
      v_target_kind := 'buzzora';
      v_target_label := 'Buzzora post';
    else
      v_href := '/experience/' || new.parent_id::text;
      v_target_kind := 'post';
      v_target_label := 'post';
    end if;
  else
    return new;
  end if;

  if v_owner is null or v_owner = new.author_id then
    return new;
  end if;

  -- If this is a reply to the post/file owner's own comment, comments_reply_notify already notifies them.
  if new.parent_comment_id is not null then
    select author_id into v_parent_comment_author
      from public.comments
      where id = new.parent_comment_id;
    if v_parent_comment_author = v_owner then
      return new;
    end if;
  -- If this is a top-level answer on a question post, comments_question_answered already notifies the asker.
  elsif new.parent_type = 'experience-post' and v_category = 'question' then
    return new;
  end if;

  select coalesce(nullif(btrim(display_name), ''), nullif(btrim(name), ''), 'Someone')
    into v_commenter
    from public.profiles
    where id = new.author_id;
  v_commenter := coalesce(v_commenter, 'Someone');

  insert into public.notifications (user_id, body, kind, data)
  values (
    v_owner,
    v_commenter || ' commented on your ' || v_target_label ||
      case when coalesce(btrim(v_title), '') <> '' then ': "' || left(btrim(v_title), 80) || '"' else '.' end,
    'new-comment',
    jsonb_build_object(
      'commenter_name', v_commenter,
      'target_kind', v_target_kind,
      'target_id', new.parent_id,
      'comment_id', new.id,
      'title', left(coalesce(btrim(v_title), ''), 120),
      'href', v_href
    )
  );
  return new;
end;
$$;

-- === Migration 65: Live retest fixes for warnings & reports ===
-- Migration 65: Live retest fixes for warnings & reports (1f4c92b follow-up)
-- 1. Account reports (target_type = 'user') notify Creator ONLY (exclude Watchers).
-- 2. Warning bell notifications include href = '/appeal'.
-- 3. Reaching 5 Red warnings automatically creates an open account_referral and notifies Creator.

create or replace function private.notify_report_filed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := private.report_kind(new.target_type);
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then 'Open' else 'Done' end;
  v_urgent boolean := coalesce(new.urgent, false);
  v_body text := format(
    '%s (%s): a %s was reported (%s).',
    case when v_urgent then 'Urgent report' else 'New report' end,
    v_status_label,
    v_kind,
    new.reason
  );
  v_data jsonb := jsonb_build_object(
    'report_id', new.id,
    'target_type', new.target_type,
    'item_kind', v_kind,
    'reason', new.reason,
    'urgent', v_urgent,
    'report_status', v_status,
    'href', case when new.target_type = 'user' then '/creator' else '/watcher' end
  );
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id, v_body, 'report-filed', v_data
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
   where p.account_status = 'active'
     and (
       r.role = 'creator'
       or (r.role = 'watcher' and new.target_type <> 'user')
       or (r.role = 'deacon' and new.target_type in ('experience-post', 'comment', 'profile-picture'))
     );
  return new;
end;
$$;
revoke execute on function private.notify_report_filed() from public, anon, authenticated;

drop trigger if exists reports_urgent_notify on public.reports;
drop trigger if exists reports_filed_notify on public.reports;
create trigger reports_filed_notify
  after insert on public.reports
  for each row execute function private.notify_report_filed();


create or replace function public.warn_user(p_kind text, p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
  v_row jsonb;
  v_reason public.moderation_reasons;
  v_before integer;
  v_after integer;
  v_warning uuid;
  v_reports uuid[];
  v_restricted boolean := false;
  v_body text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'warn') then raise exception 'You are not allowed to warn about this kind of item.'; end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'warn' = any (applies_to) and level is not null;
  if not found then raise exception 'Pick a reason from the list.'; end if;

  select o_author, o_row into v_author, v_row from private.item_snapshot(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  select red into v_before from private.warning_counts(v_author);

  insert into public.warnings (user_id, item_kind, item_id, reason_code, level, issued_by, issued_role, snapshot)
  values (v_author, p_kind, p_id, p_reason, v_reason.level, v_uid, private.top_reviewer_role(v_uid), v_row)
  returning id into v_warning;

  select red into v_after from private.warning_counts(v_author);
  v_reports := private.settle_reports(p_kind, p_id);
  perform private.clear_pins_for_item(p_kind, p_id);

  -- Crossing 3 red starts the one-week restriction, once.
  if coalesce(v_before, 0) < 3 and v_after >= 3 then
    insert into public.restrictions (user_id, caused_by_warning, set_by, ends_at)
    values (v_author, v_warning, v_uid, now() + interval '7 days');
    v_restricted := true;
  end if;

  -- Crossing 5 red automatically refers the account to the Creator and alerts Creator.
  if coalesce(v_before, 0) < 5 and v_after >= 5 then
    if not exists (select 1 from public.account_referrals where user_id = v_author and status = 'open') then
      insert into public.account_referrals (user_id, reported_by) values (v_author, v_uid);
    end if;
    perform private.notify_creators(
      'An account reached 5 red warnings. Open the Creator panel → Accounts.',
      'account-referral',
      jsonb_build_object('user_id', v_author, 'red_count', v_after, 'href', '/creator')
    );
  end if;

  perform private.log_activity(
    v_uid, 'warn', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('warning_id', v_warning, 'level', v_reason.level, 'reason_label', v_reason.label,
                       'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row,
                       'record_after', private.record_text(v_author), 'restriction_started', v_restricted)
  );

  v_body := format('You received a %s warning: %s. Your record: %s. Repeated warnings lead to restrictions.',
                   v_reason.level, v_reason.label, private.record_text(v_author));
  if v_restricted then
    v_body := v_body || ' Your account is restricted for one week: you can read and download, but not post, upload or comment.';
  end if;
  insert into public.notifications (user_id, body, kind, data)
  values (
    v_author,
    v_body,
    'warning',
    jsonb_build_object('level', v_reason.level, 'reason', p_reason, 'restricted', v_restricted, 'href', '/appeal')
  );
end;
$$;

-- Migration 66: DB-backed Likes (Experience, Buzzora, Files) + search_path hygiene (Dec 20, 2026)
--   1. Create public.likes with unique (user_id, target_type, target_id) and owner-only RLS.
--   2. Add likes_count column on public.experience_posts and public.file_posts with explicit
--      column-level SELECT grants for anon and authenticated (Migration 50 partial-select tables).
--   3. Keep likes_count synced via private.sync_likes_count() trigger (SET search_path = '').
--   4. Fix private.redirector_in(text) missing SET search_path = '' from Migration 64.
-- Fully idempotent; safe to apply multiple times.

create table if not exists public.likes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  target_type text not null check (target_type in ('experience-post', 'file')),
  target_id uuid not null,
  created_at timestamptz not null default now(),
  unique (user_id, target_type, target_id)
);

create index if not exists likes_target_idx on public.likes (target_type, target_id);
create index if not exists likes_user_idx on public.likes (user_id);

alter table public.likes enable row level security;

grant select, insert, delete on public.likes to authenticated;

drop policy if exists "likes readable by owner" on public.likes;
create policy "likes readable by owner"
  on public.likes for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "likes insertable by owner" on public.likes;
create policy "likes insertable by owner"
  on public.likes for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "likes deletable by owner" on public.likes;
create policy "likes deletable by owner"
  on public.likes for delete to authenticated
  using (auth.uid() = user_id);

alter table public.experience_posts
  add column if not exists likes_count integer not null default 0;

alter table public.file_posts
  add column if not exists likes_count integer not null default 0;

grant select (likes_count) on public.experience_posts to anon, authenticated;
grant select (likes_count) on public.file_posts to anon, authenticated;

create or replace function private.sync_likes_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.target_type = 'experience-post' then
      update public.experience_posts
         set likes_count = likes_count + 1
       where id = new.target_id;
    elsif new.target_type = 'file' then
      update public.file_posts
         set likes_count = likes_count + 1
       where id = new.target_id;
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.target_type = 'experience-post' then
      update public.experience_posts
         set likes_count = greatest(0, likes_count - 1)
       where id = old.target_id;
    elsif old.target_type = 'file' then
      update public.file_posts
         set likes_count = greatest(0, likes_count - 1)
       where id = old.target_id;
    end if;
    return old;
  end if;
  return null;
end;
$$;

revoke execute on function private.sync_likes_count() from public, anon, authenticated;

drop trigger if exists likes_sync_count on public.likes;
create trigger likes_sync_count
  after insert or delete on public.likes
  for each row execute function private.sync_likes_count();

-- Fix missing SET search_path = '' on private.redirector_in from Migration 64
alter function private.redirector_in(text) set search_path = '';

-- Migration 68: lock table-level UPDATE grants on file_posts, experience_posts,
-- and comments, and allow authenticated INSERT of id on reports (Dec 20, 2026).
--
-- Why:
--   1. In Postgres, column-level REVOKE UPDATE (body_html, ...) (Migration 55)
--      is a no-op while table-level UPDATE remains granted (Supabase's default
--      grants give authenticated table-level UPDATE on public tables).
--      Explicitly revoking table-level UPDATE from anon, authenticated and
--      re-granting ONLY safe user-editable columns to authenticated prevents
--      any author from modifying protected columns (likes_count, views,
--      upload_status, deleted_at, deleted_by, deleted_reason, body_html,
--      description_html, author_id, is_ai, posted_by, etc.) via PostgREST.
--   2. /api/reports previously used .insert(...).select("id").single(), which
--      failed with RLS 42501 for regular users because public.reports SELECT
--      is strictly staff-only. Granting INSERT (id) on public.reports to
--      authenticated lets /api/reports pass a server-generated UUID id into
--      .insert({ id, ... }) WITHOUT .select("id"), keeping reports SELECT
--      strictly staff-only.
--
-- Safe to run more than once (idempotent REVOKE/GRANT).

revoke update on public.file_posts from anon, authenticated;
grant update (title, description, updated_at, licence)
  on public.file_posts to authenticated;

revoke update on public.experience_posts from anon, authenticated;
grant update (title, body, category, custom_kind)
  on public.experience_posts to authenticated;

revoke update on public.comments from anon, authenticated;
grant update (body, updated_at)
  on public.comments to authenticated;

grant insert (id) on public.reports to authenticated;


-- ==============================================================================
-- Migration 72 (Dec 29, 2026)
-- ==============================================================================
-- Migration 72 (Dec 29, 2026): Backblaze B2 storage, 512 MB everywhere, the Creator-only
-- "AOE Curriculum" switch, and automatic checks for members' own websites.
-- Safe to run more than once. Apply BEFORE deploying the code that uses it.

-- ---------------------------------------------------------------- 1. Storage places
alter table public.file_assets drop constraint if exists file_assets_storage_backend_check;
alter table public.file_assets add constraint file_assets_storage_backend_check
  check (storage_backend in ('r2', 'b2', 'internet-archive'));
alter table public.file_assets drop constraint if exists file_assets_final_backend_check;
alter table public.file_assets add constraint file_assets_final_backend_check
  check (final_backend is null or final_backend in ('r2', 'b2', 'internet-archive'));

-- Code, skills and web apps can be posted (as links only).
alter table public.file_posts drop constraint if exists file_posts_media_type_check;
alter table public.file_posts add constraint file_posts_media_type_check
  check (media_type in ('document', 'image', 'audio', 'video', 'game', 'app', 'webapp', 'code', 'skill', 'other'));

-- ---------------------------------------------------------------- 2. 512 MB for everyone
insert into public.hub_settings (key, value) values ('upload_max_file_bytes', to_jsonb(536870912::bigint))
on conflict (key) do update set value = excluded.value, updated_at = now()
  where jsonb_typeof(public.hub_settings.value) <> 'number' or (public.hub_settings.value)::numeric > 536870912;

update public.member_upload_limits set one_time_max_file_bytes = 536870912, updated_at = now()
  where one_time_max_file_bytes > 536870912;
alter table public.member_upload_limits drop constraint if exists member_upload_limits_one_time_max_file_bytes_check;
alter table public.member_upload_limits add constraint member_upload_limits_one_time_max_file_bytes_check
  check (one_time_max_file_bytes is null or (one_time_max_file_bytes > 0 and one_time_max_file_bytes <= 536870912));

CREATE OR REPLACE FUNCTION public.get_upload_max_file(p_user uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'normal', least(536870912, coalesce((select case when jsonb_typeof(value) = 'number' then (value)::numeric::bigint end from public.hub_settings where key = 'upload_max_file_bytes'), 536870912)),
    'once', (select case when one_time_max_file_bytes is null then null else least(one_time_max_file_bytes, 536870912) end from public.member_upload_limits where user_id = p_user),
    'unlimited', private.has_role(p_user, 'creator')
  );
$function$;

CREATE OR REPLACE FUNCTION public.set_hub_setting(p_key text, p_value jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_key = 'require_2fa_staff' then
    if jsonb_typeof(p_value) <> 'boolean' then raise exception 'That setting is on or off.'; end if;
  elsif p_key = 'upload_daily_files' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 1000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a whole number of files between 0 and 1,000,000.';
    end if;
  elsif p_key = 'upload_daily_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 10000000000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 0 and 10 TB.';
    end if;
  elsif p_key = 'upload_max_file_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 1048576 or (p_value)::numeric > 536870912 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 1 MB and 512 MB.';
    end if;
  else
    raise exception 'Unknown setting.';
  end if;
  insert into public.hub_settings (key, value, updated_by) values (p_key, p_value, auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null,
                               jsonb_build_object('key', p_key, 'value', p_value));
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_member_one_time_max(p_user_id uuid, p_bytes bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'No such member.'; end if;
  if p_bytes is not null and (p_bytes <= 0 or p_bytes > 536870912) then raise exception 'A one-time lift can be at most 512 MB.'; end if;
  insert into public.member_upload_limits (user_id, one_time_max_file_bytes) values (p_user_id, p_bytes)
  on conflict (user_id) do update set one_time_max_file_bytes = excluded.one_time_max_file_bytes, updated_at = now();
  perform private.log_activity(auth.uid(), 'setting-changed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('key', 'one_time_max_file', 'bytes', p_bytes));
end;
$function$;

-- ---------------------------------------------------------------- 3. AOE Curriculum switch
-- No grant on this column to anon or members, so only the server reads it.
alter table public.file_posts add column if not exists aoe_curriculum boolean not null default false;
revoke select (aoe_curriculum), insert (aoe_curriculum), update (aoe_curriculum) on public.file_posts from anon, authenticated;

create or replace function private.guard_aoe_curriculum()
returns trigger language plpgsql set search_path = public as $$
begin
  if (tg_op = 'INSERT' and new.aoe_curriculum)
     or (tg_op = 'UPDATE' and new.aoe_curriculum is distinct from old.aoe_curriculum) then
    if coalesce(current_setting('aoe.curriculum_switch', true), '') <> 'on' then
      raise exception 'Only the Creator can use the AOE Curriculum switch.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_aoe_curriculum() from public, anon, authenticated;
drop trigger if exists file_posts_guard_aoe_curriculum on public.file_posts;
create trigger file_posts_guard_aoe_curriculum before insert or update on public.file_posts
  for each row execute function private.guard_aoe_curriculum();

-- Called with the Creator's own sign-in, right after the post is made and before any file is recorded.
create or replace function public.set_aoe_curriculum(p_post uuid, p_on boolean default true)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Unlock the Creator panel first.' using errcode = '42501';
  end if;
  perform 1 from public.file_posts where id = p_post and author_id = auth.uid() and upload_status = 'uploading' for update;
  if not found then raise exception 'That post cannot be changed now.'; end if;
  if exists (select 1 from public.file_assets where file_post_id = p_post) then
    raise exception 'That post cannot be changed now.';
  end if;
  perform set_config('aoe.curriculum_switch', 'on', true);
  update public.file_posts set aoe_curriculum = coalesce(p_on, false) where id = p_post;
  perform set_config('aoe.curriculum_switch', 'off', true);
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null,
    jsonb_build_object('key', 'aoe_curriculum', 'post_id', p_post, 'on', coalesce(p_on, false)));
  return true;
end $$;
revoke all on function public.set_aoe_curriculum(uuid, boolean) from public, anon;
grant execute on function public.set_aoe_curriculum(uuid, boolean) to authenticated, service_role;

-- Once only: the card files already kept on R2 before this change are AOE Curriculum.
do $$
begin
  if not exists (select 1 from public.hub_settings where key = 'aoe_curriculum_backfill') then
    perform set_config('aoe.curriculum_switch', 'on', true);
    update public.file_posts p set aoe_curriculum = true
     where exists (select 1 from public.file_assets a
                    where a.file_post_id = p.id and a.storage_backend = 'r2' and not a.is_link
                      and (p.section = 'cards' or coalesce(a.original_name, a.storage_path, '') ~* '\.apkg$'));
    perform set_config('aoe.curriculum_switch', 'off', true);
    insert into public.hub_settings (key, value) values ('aoe_curriculum_backfill', 'true'::jsonb);
  end if;
end $$;

-- ---------------------------------------------------------------- 4. B2 budget
create or replace function public.b2_bytes_in_use()
returns bigint language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_server();
  return coalesce((select sum(coalesce(size_bytes, 0)) from public.file_assets
    where (storage_backend = 'b2' and storage_path is not null)
       or (final_backend = 'b2' and scan_status in ('uploading', 'pending'))), 0)::bigint;
end $$;
revoke all on function public.b2_bytes_in_use() from public, anon, authenticated;
grant execute on function public.b2_bytes_in_use() to service_role;
create index if not exists file_assets_b2_idx on public.file_assets (coalesce(storage_backend, final_backend))
  where storage_backend = 'b2' or final_backend = 'b2';

create or replace function public.notify_creators_server(p_body text, p_kind text, p_data jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform private.require_server();
  perform private.notify_creators(left(p_body, 2000), p_kind, p_data);
end $$;
revoke all on function public.notify_creators_server(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.notify_creators_server(text, text, jsonb) to service_role;

-- ---------------------------------------------------------------- 5. Approved sites and shared hosts
insert into public.approved_link_hosts (host, name, active) values ('youtube.com', 'YouTube', true), ('youtu.be', 'YouTube (short links)', true)
on conflict (host) do update set active = true;

create table if not exists private.shared_link_hosts (host text primary key);
alter table private.shared_link_hosts enable row level security;
revoke all on table private.shared_link_hosts from public, anon, authenticated;
insert into private.shared_link_hosts (host) values
  ('r2.dev'), ('pages.dev'), ('workers.dev'), ('trycloudflare.com'), ('vercel.app'), ('now.sh'), ('netlify.app'), ('netlify.com'),
  ('github.io'), ('githubusercontent.com'), ('gitlab.io'), ('bitbucket.io'), ('glitch.me'), ('herokuapp.com'), ('herokussl.com'), ('web.app'),
  ('firebaseapp.com'), ('appspot.com'), ('blogspot.com'), ('run.app'), ('a.run.app'), ('cloudfunctions.net'), ('storage.googleapis.com'), ('amazonaws.com'),
  ('cloudfront.net'), ('amazonaws.cn'), ('amplifyapp.com'), ('elasticbeanstalk.com'), ('awsapprunner.com'), ('on.aws'), ('azurewebsites.net'), ('azurestaticapps.net'),
  ('azureedge.net'), ('windows.net'), ('core.windows.net'), ('blob.core.windows.net'), ('web.core.windows.net'), ('cloudapp.net'), ('cloudapp.azure.com'), ('ondigitalocean.app'),
  ('digitaloceanspaces.com'), ('fly.dev'), ('onrender.com'), ('railway.app'), ('up.railway.app'), ('replit.app'), ('replit.dev'), ('repl.co'),
  ('surge.sh'), ('deno.dev'), ('deno.net'), ('pythonanywhere.com'), ('ngrok.io'), ('ngrok.app'), ('ngrok-free.app'), ('ngrok.dev'),
  ('ngrok-free.dev'), ('loca.lt'), ('duckdns.org'), ('no-ip.org'), ('ddns.net'), ('hopto.org'), ('zapto.org'), ('sytes.net'),
  ('dyndns.org'), ('dynu.net'), ('freeddns.org'), ('dpdns.org'), ('us.kg'), ('eu.org'), ('pp.ua'), ('co.com'),
  ('us.com'), ('uk.com'), ('eu.com'), ('cn.com'), ('de.com'), ('com.de'), ('js.org'), ('carrd.co'),
  ('wixsite.com'), ('wixstudio.io'), ('weebly.com'), ('wordpress.com'), ('webflow.io'), ('framer.app'), ('framer.website'), ('framer.ai'),
  ('notion.site'), ('super.site'), ('hashnode.dev'), ('substack.com'), ('medium.com'), ('gitbook.io'), ('readthedocs.io'), ('neocities.org'),
  ('cargo.site'), ('mystrikingly.com'), ('jimdosite.com'), ('square.site'), ('myshopify.com'), ('bubbleapps.io'), ('lovable.app'), ('lovableproject.com'),
  ('bolt.host'), ('streamlit.app'), ('hf.space'), ('gradio.live'), ('codesandbox.io'), ('csb.app'), ('stackblitz.io'), ('webcontainer.io'),
  ('canva.site'), ('my.canva.site'), ('godaddysites.com'), ('b-cdn.net'), ('fastly.net'), ('akamaized.net'), ('edgekey.net'), ('backblazeb2.com'),
  ('wasabisys.com'), ('linodeobjects.com'), ('supabase.in'), ('on.fleek.co'), ('ipfs.io'), ('dweb.link'), ('codeberg.page'), ('srht.site'),
  ('kinsta.cloud'), ('translate.goog'), ('ngrok.pizza'), ('ply.gg'), ('serveo.net'), ('serveo.app'), ('nip.io'), ('sslip.io'),
  ('xip.io'), ('lvh.me'), ('localtest.me'), ('traefik.me'), ('rbndr.us'), ('1u.ms'), ('co.uk'), ('org.uk'),
  ('ac.uk'), ('gov.uk'), ('me.uk'), ('com.au'), ('net.au'), ('org.au'), ('edu.au'), ('co.nz'),
  ('org.nz'), ('co.jp'), ('ne.jp'), ('or.jp'), ('ac.jp'), ('co.kr'), ('or.kr'), ('com.cn'),
  ('net.cn'), ('org.cn'), ('edu.cn'), ('gov.cn'), ('com.tw'), ('org.tw'), ('edu.tw'), ('idv.tw'),
  ('com.hk'), ('org.hk'), ('edu.hk'), ('com.sg'), ('edu.sg'), ('com.my'), ('com.br'), ('com.mx'),
  ('com.ar'), ('co.in'), ('org.in'), ('co.za'), ('com.tr'), ('com.ru'), ('qc.ca'), ('on.ca'),
  ('bc.ca'), ('mb.ca'), ('ab.ca'), ('cloudflarestorage.com'), ('r2.cloudflarestorage.com')
on conflict (host) do nothing;

-- Same rules as src/lib/links/shared-hosts.ts.
create or replace function private.is_shared_link_host(p_host text)
returns boolean language plpgsql stable set search_path = public as $$
declare
  v text := regexp_replace(rtrim(lower(btrim(coalesce(p_host, ''))), '.'), '^www\.', '');
begin
  if v ~ '^(s3|s3-website|execute-api|compute)([.-][a-z0-9-]+)*\.amazonaws\.com(\.cn)?$'
     or v ~ '^(s3|f[0-9]{3})(\.[a-z0-9-]+)?\.backblazeb2\.com$'
     or v ~ '^[a-z0-9-]+\.r2\.cloudflarestorage\.com$'
     or v ~ '^(co|com|org|net|gov|edu|ac|gob|mil)\.[a-z]{2}$'
     or v ~ '^blogspot\.[a-z.]{2,6}$' then
    return true;
  end if;
  return exists (select 1 from private.shared_link_hosts s where s.host = v or right(s.host, char_length(v) + 1) = '.' || v);
end $$;
revoke all on function private.is_shared_link_host(text) from public, anon, authenticated;

create or replace function private.host_touches_approved(p_host text)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.approved_link_hosts h
    where h.active and (p_host = h.host or right(p_host, char_length(h.host) + 1) = '.' || h.host
                        or right(h.host, char_length(p_host) + 1) = '.' || p_host));
$$;
revoke all on function private.host_touches_approved(text) from public, anon, authenticated;

-- Rows approved before today (github.io, itch.io) stay as they are.
CREATE OR REPLACE FUNCTION public.add_link_host(p_host text, p_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_host text := lower(btrim(coalesce(p_host, '')));
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  v_host := regexp_replace(v_host, '^https?://', '');
  v_host := regexp_replace(v_host, '/.*$', '');
  if v_host !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' or position('.' in v_host) = 0 then raise exception 'Use just the website name, like itch.io.'; end if;
  -- Same address with or without "www.": "www.r2.dev" is still r2.dev.
  if private.is_shared_link_host(v_host)
     and not exists (select 1 from public.approved_link_hosts h where h.host = v_host) then
    raise exception 'Lots of different people have sites under %. Please add just one person''s own address there instead of the whole thing.', v_host;
  end if;
  insert into public.approved_link_hosts (host, name, active) values (v_host, left(btrim(coalesce(nullif(p_name, ''), v_host)), 80), true)
  on conflict (host) do update set name = excluded.name, active = true;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'link_host_added', 'host', v_host));
end;
$function$;

-- ---------------------------------------------------------------- 6. Threat feeds
CREATE OR REPLACE FUNCTION public.sync_blocked_links_feed(p_source text, p_domains text[], p_reason text DEFAULT 'Public phishing/malware blocklist feed'::text)
 RETURNS TABLE(inserted_count integer, removed_count integer, total_source_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_clean text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then
    v_reason := 'Public phishing/malware blocklist feed';
  end if;

  select coalesce(array_agg(distinct d), array[]::text[])
    into v_clean
    from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
    cross join lateral (select private.normalize_link(val) as d) n
   where d is not null
     and char_length(d) between 3 and 253
     and d !~ '\s'
     and d !~ '/'
    and not private.host_touches_approved(d)
    and not private.is_shared_link_host(d)
     and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$';

  -- Guard: never wipe a feed if caller accidentally passed an empty list.
  if coalesce(array_length(v_clean, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links where source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links
   where source = p_source
     and not (pattern = any(v_clean));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source
    from unnest(v_clean) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  select count(*) into v_total from public.blocked_links where source = p_source;
  return query select v_inserted, v_removed, v_total;
end;
$function$;

create or replace function public.sync_blocked_links_feed_entries(p_source text, p_domains text[], p_urls text[], p_reason text default 'Public phishing/malware blocklist feed')
returns table(inserted_count integer, removed_count integer, total_source_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_domains text[];
  v_urls text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_more integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  perform private.require_server();
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then v_reason := 'Public phishing/malware blocklist feed'; end if;

  -- Never a whole approved site (or a domain above one), and never a whole shared host.
  select coalesce(array_agg(distinct d), array[]::text[]) into v_domains
  from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
  cross join lateral (select private.normalize_link(val) as d) n
  where d is not null
    and char_length(d) between 3 and 253
    and d !~ '\s' and d !~ '/'
    and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'
    and not private.host_touches_approved(d)
    and not private.is_shared_link_host(d);

  select coalesce(array_agg(distinct u), array[]::text[]) into v_urls
  from unnest(coalesce(p_urls, array[]::text[])) as raw(val)
  cross join lateral (select private.normalize_link(val) as u) n
  where u is not null
    and char_length(u) between 3 and 300
    and u !~ '\s'
    and u ~ '^[^/]+/.+';

  if coalesce(array_length(v_domains, 1), 0) + coalesce(array_length(v_urls, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links b where b.source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links b
  where b.source = p_source
    and not (b.pattern = any(case when b.kind = 'url' then v_urls else v_domains end));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source from unnest(v_domains) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select u, 'url', v_reason, null, p_source from unnest(v_urls) as u
  on conflict (pattern) do nothing;
  get diagnostics v_more = row_count;

  select count(*) into v_total from public.blocked_links b where b.source = p_source;
  return query select v_inserted + v_more, v_removed, v_total;
end;
$$;
revoke all on function public.sync_blocked_links_feed_entries(text, text[], text[], text) from public, anon, authenticated;
grant execute on function public.sync_blocked_links_feed_entries(text, text[], text[], text) to service_role;

-- Earlier feed rows that shut a whole approved site.
delete from public.blocked_links where source <> 'manual' and kind = 'domain' and private.host_touches_approved(pattern);

-- ---------------------------------------------------------------- 7. Members' own websites
create table if not exists public.member_link_sites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  host text not null check (char_length(host) between 3 and 200 and host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$'),
  status text not null default 'pending' check (status in ('pending', 'active', 'blocked', 'removed')),
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  removed_by uuid references public.profiles (id) on delete set null,
  removed_at timestamptz,
  digested_at timestamptz,
  unique (user_id, host)
);
create index if not exists member_link_sites_removed_by_idx on public.member_link_sites (removed_by) where removed_by is not null;
alter table public.member_link_sites enable row level security;
revoke all on table public.member_link_sites from public, anon, authenticated;
grant select on table public.member_link_sites to authenticated;
grant all on table public.member_link_sites to service_role;
drop policy if exists "members see their own link sites" on public.member_link_sites;
create policy "members see their own link sites" on public.member_link_sites for select to authenticated
  using ((select auth.uid()) = user_id);

alter table public.file_assets add column if not exists member_site_id uuid references public.member_link_sites (id) on delete set null;
alter table public.file_assets add column if not exists link_status text not null default 'ok';
alter table public.file_assets add column if not exists link_hidden_reason text;
alter table public.file_assets add column if not exists link_checked_at timestamptz;
alter table public.file_assets drop constraint if exists file_assets_link_status_check;
alter table public.file_assets add constraint file_assets_link_status_check check (link_status in ('ok', 'pending', 'hidden'));
create index if not exists file_assets_member_site_idx on public.file_assets (member_site_id) where member_site_id is not null;
create index if not exists file_assets_links_idx on public.file_assets (link_checked_at nulls first) where is_link;
grant select (link_status) on public.file_assets to anon, authenticated;

-- Waiting and hidden links are seen only by their author and by reviewers.
drop policy if exists "only cleared links are public" on public.file_assets;
create policy "only cleared links are public" on public.file_assets as restrictive for select to public
  using (
    link_status = 'ok'
    or exists (select 1 from public.file_posts p where p.id = file_assets.file_post_id and p.author_id = (select auth.uid()))
    or private.reviewer_can((select auth.uid()), 'file', 'view')
  );

-- A new stored file: right place, right size, never for link-only kinds.
-- A new member-site link: only by the member that site belongs to.
create or replace function private.guard_file_asset_rules()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_post record;
  v_site public.member_link_sites;
begin
  select author_id, media_type, section, aoe_curriculum into v_post from public.file_posts where id = new.file_post_id;
  if not found then return new; end if;

  if not new.is_link and new.scan_status in ('uploading', 'pending') then
    if v_post.media_type in ('game', 'app', 'webapp', 'code', 'skill') or v_post.section in ('games', 'apps') then
      raise exception 'Games, apps, code and skills are shared as links.' using errcode = 'P0001';
    end if;
    if coalesce(new.size_bytes, 0) > 536870912 then
      raise exception 'This file is over 512 MB. Please share a link instead.' using errcode = 'P0001';
    end if;
    if new.final_backend = 'internet-archive'
       or (new.final_backend = 'r2' and not v_post.aoe_curriculum)
       or (new.final_backend = 'b2' and v_post.aoe_curriculum) then
      raise exception 'That storage place does not fit this post.' using errcode = '42501';
    end if;
  end if;

  if new.is_link then
    if new.member_site_id is not null then
      select * into v_site from public.member_link_sites where id = new.member_site_id;
      if v_site.id is null or v_site.user_id <> v_post.author_id
         or v_site.host <> regexp_replace(lower(coalesce(new.link_host, '')), '^www\.', '')
         or v_site.status not in ('pending', 'active') then
        raise exception 'That website cannot be used here.' using errcode = '42501';
      end if;
      if v_site.status = 'pending' then new.link_status := 'pending'; end if;
      if new.link_status = 'ok' and exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = new.file_post_id and r.status = 'open') then
        new.link_status := 'hidden'; new.link_hidden_reason := 'reported';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_file_asset_rules() from public, anon, authenticated;
drop trigger if exists file_assets_guard_rules on public.file_assets;
create trigger file_assets_guard_rules before insert on public.file_assets
  for each row execute function private.guard_file_asset_rules();

-- May this member use this site? Returns { ok, id?, status?, code? }.
create or replace function public.claim_member_link_site(p_user uuid, p_host text, p_verdict text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_host text := regexp_replace(lower(btrim(coalesce(p_host, ''))), '^www\.', '');
  v_created timestamptz;
  v_site public.member_link_sites;
  v_count integer;
begin
  perform private.require_server();
  if p_verdict not in ('ok', 'pending') then raise exception 'Unknown verdict.'; end if;
  select created_at into v_created from public.profiles where id = p_user;
  if v_created is null or not private.can_participate(p_user) then
    return jsonb_build_object('ok', false, 'code', 'site-not-allowed');
  end if;
  if v_created > now() - interval '7 days' then
    return jsonb_build_object('ok', false, 'code', 'site-too-new');
  end if;
  if v_host !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$' or v_host ~ '(^|\.)xn--' or char_length(v_host) > 200
     or private.is_shared_link_host(v_host) or private.shortener_in(v_host) is not null then
    return jsonb_build_object('ok', false, 'code', 'link-unsafe-host');
  end if;
  if private.blocked_link_in(v_host) is not null then
    return jsonb_build_object('ok', false, 'code', 'link-blocked');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('member_link_sites:' || p_user::text, 0));
  select * into v_site from public.member_link_sites where user_id = p_user and host = v_host for update;
  if found then
    if v_site.status in ('blocked', 'removed') then
      return jsonb_build_object('ok', false, 'code', 'link-blocked');
    end if;
    if p_verdict = 'ok' then
      update public.member_link_sites set status = 'active', checked_at = now() where id = v_site.id returning * into v_site;
    end if;
    return jsonb_build_object('ok', true, 'id', v_site.id, 'status', v_site.status);
  end if;
  select count(*) into v_count from public.member_link_sites where user_id = p_user and status in ('pending', 'active');
  if v_count >= 3 then
    return jsonb_build_object('ok', false, 'code', 'site-limit');
  end if;
  insert into public.member_link_sites (user_id, host, status, checked_at)
  values (p_user, v_host, case when p_verdict = 'ok' then 'active' else 'pending' end, case when p_verdict = 'ok' then now() end)
  returning * into v_site;
  return jsonb_build_object('ok', true, 'id', v_site.id, 'status', v_site.status);
end $$;
revoke all on function public.claim_member_link_site(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_member_link_site(uuid, text, text) to service_role;

-- Status a cleared link should have right now.
create or replace function private.cleared_link_hold(p_post uuid, p_site uuid)
returns boolean language sql stable set search_path = public as $$
  select p_site is not null and exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = p_post and r.status = 'open');
$$;
revoke all on function private.cleared_link_hold(uuid, uuid) from public, anon, authenticated;

-- The server records a re-check of one link: 'ok' or a reason to hide it.
create or replace function public.record_link_check(p_asset uuid, p_result text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_a public.file_assets;
  v_author uuid;
begin
  perform private.require_server();
  select * into v_a from public.file_assets where id = p_asset and is_link for update;
  if not found then return; end if;
  if p_result = 'ok' then
    update public.file_assets set link_checked_at = now() where id = p_asset;
    if v_a.link_status = 'pending' or (v_a.link_status = 'hidden' and v_a.link_hidden_reason in ('blocked', 'dns')) then
      if v_a.member_site_id is not null and not exists (select 1 from public.member_link_sites s where s.id = v_a.member_site_id and s.status = 'active') then
        return;
      end if;
      if private.blocked_link_in(v_a.link_url) is not null then return; end if;
      if private.cleared_link_hold(v_a.file_post_id, v_a.member_site_id) then
        update public.file_assets set link_status = 'hidden', link_hidden_reason = 'reported' where id = p_asset;
      else
        update public.file_assets set link_status = 'ok', link_hidden_reason = null where id = p_asset;
        if v_a.link_status = 'pending' then
          select author_id into v_author from public.file_posts where id = v_a.file_post_id;
          insert into public.notifications (user_id, body, kind, data)
          values (v_author, 'Good news! Your link to ' || coalesce(v_a.link_host, 'that site') || ' passed its safety check and is up now.',
                  'link-check', jsonb_build_object('post_id', v_a.file_post_id, 'asset_id', v_a.id, 'href', '/files/' || v_a.file_post_id));
        end if;
      end if;
    end if;
    return;
  end if;
  if v_a.link_status = 'hidden' and v_a.link_hidden_reason = 'removed' then
    update public.file_assets set link_checked_at = now() where id = p_asset;
    return;
  end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = left(p_result, 40), link_checked_at = now() where id = p_asset;
  if v_a.link_hidden_reason is distinct from left(p_result, 40) then
    select author_id into v_author from public.file_posts where id = v_a.file_post_id;
    insert into public.notifications (user_id, body, kind, data)
    values (v_author, 'Sorry! We tucked away your link to ' || coalesce(v_a.link_host, 'that site') || ' because it did not pass a safety check.',
            'link-check', jsonb_build_object('post_id', v_a.file_post_id, 'asset_id', v_a.id, 'href', '/files/' || v_a.file_post_id));
  end if;
end $$;
revoke all on function public.record_link_check(uuid, text) from public, anon, authenticated;
grant execute on function public.record_link_check(uuid, text) to service_role;

create or replace function public.record_member_site_check(p_site uuid, p_result text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform private.require_server();
  update public.member_link_sites
     set status = case when p_result = 'ok' then 'active' else 'blocked' end, checked_at = now()
   where id = p_site and status <> 'removed';
  if found and p_result <> 'ok' then
    perform public.record_link_check(a.id, 'dns') from public.file_assets a where a.member_site_id = p_site;
  end if;
end $$;
revoke all on function public.record_member_site_check(uuid, text) from public, anon, authenticated;
grant execute on function public.record_member_site_check(uuid, text) to service_role;

-- Which posted links are on the block list right now, in one query.
create or replace function public.blocked_posted_links()
returns table(asset_id uuid, pattern text) language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_server();
  return query
    select a.id, x.hit from public.file_assets a
    cross join lateral (select private.blocked_link_in(a.link_url) as hit) x
    where a.is_link and a.link_url is not null and x.hit is not null;
end $$;
revoke all on function public.blocked_posted_links() from public, anon, authenticated;
grant execute on function public.blocked_posted_links() to service_role;

-- A reported post's member-site links wait out of sight until the report is reviewed.
create or replace function private.hold_links_on_report()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.target_type <> 'file' then return new; end if;
  if new.status = 'open' then
    update public.file_assets set link_status = 'hidden', link_hidden_reason = 'reported'
     where file_post_id = new.target_id and is_link and member_site_id is not null and link_status = 'ok';
  elsif tg_op = 'UPDATE' and old.status = 'open' and not exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = new.target_id and r.status = 'open') then
    update public.file_assets a set link_status = 'ok', link_hidden_reason = null
     where a.file_post_id = new.target_id and a.link_hidden_reason = 'reported'
       and exists (select 1 from public.member_link_sites s where s.id = a.member_site_id and s.status = 'active')
       and private.blocked_link_in(a.link_url) is null;
    -- Anything still held now waits for the next automatic check.
    update public.file_assets set link_status = 'pending', link_hidden_reason = null
     where file_post_id = new.target_id and link_hidden_reason = 'reported';
  end if;
  return new;
end $$;
revoke all on function private.hold_links_on_report() from public, anon, authenticated;
drop trigger if exists reports_hold_links on public.reports;
create trigger reports_hold_links after insert or update of status on public.reports
  for each row execute function private.hold_links_on_report();

-- Watchers and the Creator: see and remove member sites.
create or replace function public.list_member_link_sites()
returns table(id uuid, user_id uuid, member_name text, host text, status text, created_at timestamptz, checked_at timestamptz, links integer, held integer)
language plpgsql security definer set search_path = public as $$
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can see this.' using errcode = '42501'; end if;
  return query
    select s.id, s.user_id, coalesce(nullif(btrim(p.display_name), ''), p.name, ''), s.host, s.status, s.created_at, s.checked_at,
           (select count(*)::integer from public.file_assets a where a.member_site_id = s.id),
           (select count(*)::integer from public.file_assets a where a.member_site_id = s.id and a.link_status = 'hidden')
      from public.member_link_sites s join public.profiles p on p.id = s.user_id
     order by (s.status = 'removed'), s.created_at desc
     limit 300;
end $$;
revoke all on function public.list_member_link_sites() from public, anon;
grant execute on function public.list_member_link_sites() to authenticated, service_role;

create or replace function public.remove_member_link_site(p_site uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_site public.member_link_sites;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can do this.' using errcode = '42501'; end if;
  update public.member_link_sites set status = 'removed', removed_by = auth.uid(), removed_at = now()
   where id = p_site and status <> 'removed' returning * into v_site;
  if not found then return; end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = 'removed' where member_site_id = p_site;
  perform private.log_activity(auth.uid(), 'blocklist-add', null, null, v_site.user_id, null,
    jsonb_build_object('kind', 'member-site', 'host', v_site.host, 'site_id', v_site.id), null);
end $$;
revoke all on function public.remove_member_link_site(uuid) from public, anon;
grant execute on function public.remove_member_link_site(uuid) to authenticated, service_role;

-- A member tidies away one of their own sites (its links go out of sight too).
create or replace function public.drop_my_link_site(p_site uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in required.'; end if;
  perform 1 from public.member_link_sites where id = p_site and user_id = auth.uid() and status in ('pending', 'active') for update;
  if not found then return; end if;
  if exists (select 1 from public.file_assets where member_site_id = p_site and link_hidden_reason = 'reported') then
    raise exception 'This website is being looked at right now. Please try again later.';
  end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = 'removed' where member_site_id = p_site;
  delete from public.member_link_sites where id = p_site;
end $$;
revoke all on function public.drop_my_link_site(uuid) from public, anon;
grant execute on function public.drop_my_link_site(uuid) to authenticated, service_role;

-- Once a day: tell the Creator about new member sites. Returns how many were new.
create or replace function public.send_member_sites_digest()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_list text;
  v_ids uuid[];
begin
  perform private.require_server();
  select coalesce(array_agg(id), '{}'), count(*)::integer,
         string_agg(host || case when status = 'active' then '' else ' (' || status || ')' end, ', ' order by created_at)
    into v_ids, v_n, v_list
    from public.member_link_sites where digested_at is null;
  if v_n = 0 then return 0; end if;
  perform private.notify_creators(
    'New member websites today (' || v_n || '): ' || left(v_list, 1500) || case when char_length(v_list) > 1500 then '...' else '' end,
    'member-sites-digest', jsonb_build_object('count', v_n, 'href', '/creator'));
  update public.member_link_sites set digested_at = now() where id = any(v_ids);
  return v_n;
end $$;
revoke all on function public.send_member_sites_digest() from public, anon, authenticated;
grant execute on function public.send_member_sites_digest() to service_role;

-- ============================================================================
-- 20270101_74_unsuspend_clears_restrictions.sql
-- ============================================================================
-- Owner decision: lifting a suspension also ends the posting restrictions that are still active.
-- Only the active limit ends. Warnings, restrictions and moderation history stay recorded,
-- and warning counts used for escalation are not changed.
-- A trigger covers every unsuspend path: public.lift_suspension, public.set_account_status
-- (Creator panel) and public.undo_activity. It runs in the same transaction.
-- Restoring a deleted account does not change its restrictions.
-- Safe to run twice. Apply only with the owner's yes, after a backup.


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

-- ============================================================================
-- 20270101_75_staff_read_moderation_history.sql
-- ============================================================================
-- Owner decision: the Creator, Watchers and Deacons can read an account's moderation record.
-- Read-only RPCs return only moderation fields. They hide who the staff members were and do not
-- expose the Creator's full activity log or private profile data.
-- Existing table grants and RLS policies stay unchanged.
-- Safe to run twice. Apply only with the owner's yes, after a backup.


create or replace function private.can_read_moderation_history()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return false; end if;
  if private.has_role(v_uid, 'creator') then
    return coalesce(private.creator_unlocked(false), false);
  end if;
  if private.has_role(v_uid, 'watcher') or private.has_role(v_uid, 'deacon') then
    if not private.author_is_active(v_uid) then return false; end if;
    if private.setting_true('require_2fa_staff') and not private.is_aal2() then return false; end if;
    return true;
  end if;
  return false;
end;
$$;
revoke all on function private.can_read_moderation_history() from public, anon, authenticated;

create or replace function public.staff_find_moderation_accounts(p_query text default '')
returns table (user_id uuid, user_name text, account_status text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
begin
  if not private.can_read_moderation_history() then
    raise exception 'Not allowed to read moderation records.' using errcode = '42501';
  end if;
  return query
    select p.id, coalesce(nullif(btrim(p.display_name), ''), p.name, '')::text, p.account_status::text
      from public.profiles p
     where (
       v_query <> ''
       and (strpos(lower(coalesce(p.display_name, '')), lower(v_query)) > 0
            or strpos(lower(coalesce(p.name, '')), lower(v_query)) > 0
            or p.id::text = lower(v_query))
     ) or (
       v_query = ''
       and (
         exists (select 1 from public.warnings w where w.user_id = p.id)
         or exists (select 1 from public.restrictions r where r.user_id = p.id)
         or exists (select 1 from public.activity_log l where l.subject_user_id = p.id
                      and l.action in ('warn','restrict','suspend','lift-suspension','restriction-cleared'))
         or exists (select 1 from public.moderation_archive a where a.subject_user_id = p.id
                      and a.source in ('warnings','restrictions','activity_log'))
       )
     )
     order by 2, 1
     limit 50;
end;
$$;

create or replace function public.staff_moderation_history(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not private.can_read_moderation_history() then
    raise exception 'Not allowed to read moderation records.' using errcode = '42501';
  end if;

  with
  w as (
    select to_jsonb(x) as j, false as archived from public.warnings x where x.user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'warnings'
  ),
  r as (
    select to_jsonb(x) as j, false as archived from public.restrictions x where x.user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'restrictions'
  ),
  l as (
    select to_jsonb(x) as j, false as archived from public.activity_log x where x.subject_user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'activity_log'
  ),
  events as (
    select 'warning'::text as kind, 'warning'::text as action, w.j ->> 'created_at' as at,
           jsonb_build_object(
             'level', w.j ->> 'level',
             'reason', coalesce(m.label, w.j ->> 'reason_code'),
             'reason_code', w.j ->> 'reason_code',
             'role', w.j ->> 'issued_role',
             'ended_at', w.j ->> 'undone_at',
             'status', case when w.j ->> 'undone_at' is not null then 'removed' else 'recorded' end,
             'archived', w.archived
           ) as info
      from w left join public.moderation_reasons m on m.code = w.j ->> 'reason_code'
    union all
    select 'restriction', 'restriction', r.j ->> 'started_at',
           jsonb_build_object(
             'ends_at', r.j ->> 'ends_at',
             'ended_at', r.j ->> 'lifted_at',
             'note', r.j ->> 'lifted_reason',
             'status', case when r.j ->> 'lifted_at' is null and (r.j ->> 'ends_at')::timestamptz > now()
                            then 'active' else 'ended' end,
             'archived', r.archived
           )
      from r
    union all
    select 'history', l.j ->> 'action', l.j ->> 'created_at',
           jsonb_build_object(
             'reason', coalesce(m.label, l.j ->> 'reason_code', l.j -> 'details' ->> 'reason_label'),
             'reason_code', l.j ->> 'reason_code',
             'role', l.j ->> 'actor_role',
             'note', l.j -> 'details' ->> 'note',
             'undid_action', l.j -> 'details' ->> 'undid_action',
             'original_ends_at', l.j -> 'details' ->> 'original_ends_at',
             'archived', l.archived
           )
      from l left join public.moderation_reasons m on m.code = l.j ->> 'reason_code'
     where l.j ->> 'action' in (
       'warn','restrict','suspend','lift-suspension','restriction-cleared','remove-warning',
       'report-to-creator','dismiss-referral','appeal-decided','delete-account','restore-account',
       'copyright-strike','copyright-strike-cleared','close-for-infringement'
     )
        or (l.j ->> 'action' = 'undo'
            and l.j -> 'details' ->> 'undid_action' in ('warn','restrict','suspend','delete-account'))
  )
  select jsonb_build_object(
    'warnings', (select to_jsonb(c) from private.warning_counts(p_user_id) c),
    'account_status', (select p.account_status from public.profiles p where p.id = p_user_id),
    'restricted', private.is_restricted(p_user_id),
    'events', coalesce((
      select jsonb_agg(e.info || jsonb_build_object('kind', e.kind, 'action', e.action, 'at', e.at)
                       order by e.at::timestamptz desc nulls last,
                                case e.kind when 'history' then 0 when 'restriction' then 1 else 2 end)
        from events e
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.staff_find_moderation_accounts(text) from public, anon;
revoke all on function public.staff_moderation_history(uuid) from public, anon;
grant execute on function public.staff_find_moderation_accounts(text) to authenticated, service_role;
grant execute on function public.staff_moderation_history(uuid) to authenticated, service_role;

-- ============================================================================
-- 20270101_76_lifted_suspension_notification.sql
-- ============================================================================
-- Update the notification written when a suspension is lifted.
-- Changes only the notification text in the current functions and keeps their permissions.
-- Previously saved notifications stay as they are; the site translates both versions.
-- Safe to run twice. Apply only with the owner's yes, after a backup.


do $migration$
declare
  v_fn text;
  v_oid oid;
  v_def text;
  v_old text := $old$'Your suspension was lifted. You can use your account again.'$old$;
  v_new text := $new$'Your suspension was lifted. You can use your account again. Past warnings stay on your record.'$new$;
begin
  foreach v_fn in array array[
    'public.undo_activity(bigint)',
    'public.set_account_status(uuid,text,text)',
    'public.lift_suspension(uuid,text)'
  ] loop
    v_oid := to_regprocedure(v_fn);
    if v_oid is null then
      raise exception 'Missing function %', v_fn;
    end if;
    v_def := pg_get_functiondef(v_oid);
    if strpos(v_def, v_old) > 0 then
      execute replace(v_def, v_old, v_new);
    elsif strpos(v_def, v_new) = 0 then
      raise exception 'Expected notification text not found in %', v_fn;
    end if;
  end loop;
end;
$migration$;
