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
