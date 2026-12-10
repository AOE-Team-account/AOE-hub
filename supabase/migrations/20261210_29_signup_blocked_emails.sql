-- Sign-up email block list (Carita via Robin, 10 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of
-- this branch (Creator panel "Block list", the sign-up pre-check and the Before-User-Created
-- hook check). Mirrors supabase/schema.sql (section "Migration 20261210_29").
-- Must run AFTER 03 and 08 (private helpers: private.creator_unlocked). Safe to run more than once.
--  * public.blocked_emails: one row per blocked email, stored normalized (trim + lowercase;
--    a CHECK refuses anything else). Only the Creator (private.creator_unlocked) can read,
--    add or remove rows. There is no update: remove and add again.
--  * A BEFORE INSERT trigger on auth.users refuses a blocked email. It runs inside the database,
--    so it also stops someone who calls Supabase Auth directly and skips the hub's pages.
--    The exception text is "email_blocked"; the app shows the polite message for it.
--  * public.is_email_blocked(text): server-only helper (service_role) for the sign-up
--    pre-check and the Before-User-Created hook.
-- Same default privileges as earlier policy migrations: new functions stay server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;

create table if not exists public.blocked_emails (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  note text,
  added_at timestamptz not null default now(),
  added_by uuid references auth.users (id) on delete set null,
  constraint blocked_emails_email_normalized check (email = lower(btrim(email)) and email <> ''),
  constraint blocked_emails_note_length check (note is null or char_length(note) <= 1000)
);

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

-- Server-only yes/no for the sign-up pre-check and the Before-User-Created hook.
create or replace function public.is_email_blocked(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.blocked_emails b where b.email = lower(btrim(p_email)));
$$;
revoke execute on function public.is_email_blocked(text) from public, anon, authenticated;
grant execute on function public.is_email_blocked(text) to service_role;

-- The unbypassable check: runs for every new row in auth.users, however it was made.
create or replace function public.refuse_blocked_signup_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is not null
     and exists (select 1 from public.blocked_emails b where b.email = lower(btrim(new.email))) then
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

-- Removal record (BC PIPA s.35(1), Leo 10 Dec 2026): blocking an email is a decision that affects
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

-- Cleanup: rows older than 1 year should be deleted. Server-only; NOT scheduled here (no cron entry
-- is added). Run it from a later server job, or by hand, only with Carita's yes.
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
--   insert into public.blocked_emails (email, note) values ('bad@example.com', 'test');
--   insert into auth.users (id, email) values (gen_random_uuid(), '  BAD@Example.com ');  -- must fail: email_blocked
--   insert into public.blocked_emails (email) values ('Not-Normal@Example.com');            -- must fail: check constraint
--   -- As a normal signed-in member: select * from public.blocked_emails;  -- returns no rows
