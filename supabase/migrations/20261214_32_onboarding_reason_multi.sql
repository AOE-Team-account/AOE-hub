-- Onboarding question "What brought you here?" can have more than one answer.
-- profiles.onboarding_reason changes from one word (text) to a list of words (text[]).
-- Old rows keep their answer: a single word becomes a list with that one word; NULL stays NULL.
-- Additive and backward compatible: nothing is deleted, and old single values stay readable.
-- No default, view, function, trigger, index or RLS policy on this column needs changing
-- (checked live, read-only, Dec 14 2026). The column-level UPDATE grant for signed-in members stays.
-- Safe to run twice: the type change only happens while the column is still plain text.
-- Apply only with the owner's yes, after a backup.

begin;

-- 1. Remove the old one-word check (live name confirmed: profiles_onboarding_reason_check).
alter table public.profiles drop constraint if exists profiles_onboarding_reason_check;
-- Also drop the new check if this file is run a second time, so the type change below is free to run.
alter table public.profiles drop constraint if exists profiles_onboarding_reason_allowed;

-- 2. Change the type, only if it is still plain text.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'onboarding_reason' and data_type = 'text'
  ) then
    alter table public.profiles
      alter column onboarding_reason type text[]
      using case when onboarding_reason is null then null else array[onboarding_reason] end;
  end if;
end $$;

-- 3. Every chosen answer must be one of the four words. NULL (never answered) is allowed.
alter table public.profiles add constraint profiles_onboarding_reason_allowed
  check (onboarding_reason is null or onboarding_reason <@ array['curriculum', 'community', 'philosophy', 'notsure']::text[]);

commit;
