-- Onboarding questions 1 and 2 get an "Other" choice.
-- Adds 'other' to the values allowed in profiles.onboarding_experience and profiles.onboarding_reason.
-- Every existing value stays allowed, and NULL stays allowed. No data, grants or RLS policies change.
-- Q3 (profiles.referral_source) already allows 'other'.
-- Safe to run twice. Apply this before deploying the code that shows the new choices.
-- Apply only with the owner's yes, after a backup.

begin;
SET lock_timeout = '5s';

alter table public.profiles drop constraint if exists profiles_onboarding_experience_check;
alter table public.profiles add constraint profiles_onboarding_experience_check
  check (onboarding_experience in ('homeschooling', 'in-school', 'unschooling', 'want-to-know-more', 'new-way-of-learning', 'other'));

alter table public.profiles drop constraint if exists profiles_onboarding_reason_allowed;
alter table public.profiles add constraint profiles_onboarding_reason_allowed
  check (onboarding_reason is null or onboarding_reason <@ array['curriculum', 'community', 'philosophy', 'other', 'notsure']::text[]);

commit;
