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
