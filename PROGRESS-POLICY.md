# Policy changes: progress note

Branch `coco/policy-changes` (from `6ffea59`). Box copy only. The full plan is in
`COCO-POLICY-CHANGES.md` (outside the repo), and Leo's rules are in his spec of 27 Nov 2026.

## Rules for this work

- Do one item at a time and finish it fully before starting the next.
- Commit after every step, and before and after every Freebuff task.
- No push, no deploy, and nothing applied to live Supabase without Carita's yes.
- New migrations are files only, numbered 11 onwards (`20261127_11_...`). They must be
  safe to run twice and must not assume 02, 05 or 07 are live.
- Keep `supabase/schema.sql` and the 4 parts in step (`scripts/split-schema-parts.py`).
- No secrets or `.env` values in commits (the gitleaks hook is on).
- The final policy texts wait for Leo's updated drafts. Use clear placeholders until then.
- Freebuff gets small, low-risk UI and wording tasks only. Database, RLS, server write
  paths and erase jobs stay with Coco.
- Freebuff hand-off (Carita, 27 Nov 4:14 PM): the branch is not pushed. Robin copies only
  the files a task lists into an empty folder on Carita's Mac (no .env, keys, git or
  node_modules). Freebuff edits them, Robin copies them back, Coco checks and commits.
  Each task lists "Files Robin copies in" and "Files Freebuff returns". The i18n add/set
  scripts need npm packages, so Freebuff edits the JSON files directly (exact text for
  all 3 languages is given); `scripts/i18n-check.mjs` runs with plain node.

## Carita's decisions (27 Nov 2026)

- Accounts are 18+ only, as the default setting (item 5, not started).
- Liability cap: CAD $50 (policy text, later).
- Governing law: British Columbia (policy text, later).
- Upload licence: non-commercial use only (policy text, later).

## Done

- Step 0: this note.
- Item 1, database and server (Coco): migration `20261127_11_policy1_consent_records.sql`,
  mirrored in `supabase/schema.sql` and the 4 parts.
  - New table `consent_records`, one row per agreement to the Terms + Copyright Policy:
    account id, both versions, UTC time, method (`signup` / `reconsent_after_change`;
    `imported_legacy` for rows copied once from the old `terms_acceptances`), screen
    language. No IP. No foreign key, so rows outlive the 30-day erase.
  - `terms_versions.material`: members are asked again only after a material change.
    A small fix is published with `material = false`.
  - Sign-up (`handle_new_user`) records consent; the old table is no longer written.
  - `pending_terms()` lists only the Terms and the Copyright Policy, and only when needed.
  - Re-agree: `POST /api/consent` calls `record_consent()` (server only, checks the
    versions are current, ignores repeats). The page `/policies-update` uses it.
  - Retention: erasing an account stamps `account_closed_at`; the daily purge-trash job
    calls `purge_closed_consent_records()`, which keeps records for
    `consent_retention_after_close_days` (hub_settings, default 1095, never under 365).
  - RLS: members read only their own rows; no member writes; a trigger blocks edits and
    deletes outside the purge.
  - "Download my data" includes the consent records.
  - Checks: `scripts/tests/local-db/assert-checks.sql` section 8.

## Waiting

- Item 1, UI wording (Freebuff): task A (separate age and consent boxes on sign-up, Privacy
  shown, not agreed to) and task B (re-agree screen summary, tick box, Privacy notice).
  Drafts: `freebuff-tasks/item1-*.md` (outside the repo). Coco checks each commit after.
- Final wording for all of the above: Leo's updated drafts (placeholders say [DRAFT]).

## Notes for later items

- Retire `accept_terms()` and the old `terms_acceptances` table after the deploy (they are
  kept only so the old code keeps working until then).
- Do not publish a material Terms/Copyright version before the new code is live.
- To change the retention: update `hub_settings` key `consent_retention_after_close_days`
  (SQL editor). It is not in the Creator panel yet.

## Next

- Item 2: repeat-infringer strikes (migration 12).
