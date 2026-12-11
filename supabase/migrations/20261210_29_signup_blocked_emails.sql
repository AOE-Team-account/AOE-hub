-- Sign-up email block list (Carita via Robin, 10 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of
-- this branch (Creator panel "Block list", the Before-User-Created hook check and the daily purge job). Mirrors supabase/schema.sql (section "Migration 20261210_29").
-- Must run AFTER 03 and 08 (private helpers: private.creator_unlocked). Safe to run more than once.
--  * public.blocked_emails: one row per blocked email: `email` as typed (trimmed) and a `normalized_email`
--    match key (see normalize_email_for_block below; unique). Only the Creator (private.creator_unlocked) can read,
--    add or remove rows. There is no update: remove and add again.
--  * A BEFORE INSERT trigger on auth.users refuses a blocked email, and a BEFORE UPDATE OF email, email_change
--    trigger refuses a member changing to one (email_blocked). It runs inside the database,
--    so it also stops someone who calls Supabase Auth directly and skips the hub's pages.
--    The exception text is "email_blocked"; the app shows the polite message for it.
--  * public.is_email_blocked(text): server-only helper (service_role) for the Before-User-Created hook.
--    There is no public "is this email blocked" page or route: nobody can ask the hub about an address
--    except by trying to sign up (which Supabase protects with its captcha).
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
