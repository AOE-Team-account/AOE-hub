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

- Accounts are 18+ only, as the default setting (item 5): migration 17.
- Liability cap: CAD $50 (policy text, later).
- Governing law: Manitoba (Winnipeg) — changed from British Columbia on 11 Dec 2026 at Carita's request (policy text).
- Upload licence: non-commercial use only (policy text, later).
- Moderation records are kept 1 year after an account closes (16:34): migration 14.
- Baseless-notice suspension: 90 days by default (17:03): `baseless_notice_suspension_days`, migration 16.
- Every time-limited penalty or hold ends by itself in code, no manual undo (17:04): migration 20.
- Canadian notice records: 12 months by default, keeping the forwarded-to email as proof (17:15): migration 18.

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
    `consent_retention_after_close_days` (hub_settings, default 365 since migration 14, never under 365).
  - RLS: members read only their own rows; no member writes; a trigger blocks edits and
    deletes outside the purge.
  - "Download my data" includes the consent records.
  - Checks: `scripts/tests/local-db/assert-checks.sql` section 8.

- Item 2, database and server (Coco): migration `20261127_12_policy2_copyright_strikes.sql`,
  mirrored in `supabase/schema.sql` and the 4 parts.
  - `copyright_strikes`: one strike per notice acted on (unique per notice); cleared, never
    deleted (`counter_notice_restore`, `appeal_overturned`, `notice_withdrawn`, `staff_error`);
    counted apart from the green/yellow/red warnings. No foreign keys, so rows outlive the
    30-day erase; the closing day is stamped when the account is erased.
  - Limit: `copyright_strike_limit` (3) uncleared strikes in `copyright_strike_window_days`
    (365) puts the member in the Creator's queue and notifies the Creator. Closing is a
    Creator action (`close_account_for_infringement`), never automatic; "deliberate
    copying" can close at once.
  - `account_ban_hashes`: keyed HMAC-SHA256 of the email (server secret `BAN_HASH_SECRET`,
    32+ characters; method in `ban_email_hash_method`, default `hmac-sha256-v1`, UNDECIDED).
    The email itself is never stored. Sign-ups are checked by the Supabase "Before User
    Created" hook at `/api/auth-hooks/before-user-created` (`BEFORE_USER_CREATED_HOOK_SECRET`).
  - Retention: `copyright_strike_retention_after_close_days` and `ban_hash_retention_days`
    (365 since migration 14, never under 365) via `purge_closed_strike_records()` in the
    daily purge-trash job. To change: the settings only.
  - Rights: members read their own strikes (not the staff note or who gave them); the
    Creator reads through `copyright_strike_queue()` / `list_copyright_strikes()`; every write
    is server-only via `POST /api/moderation/copyright-strikes` after the Creator check.
    Ban hashes: server only. A trigger blocks edits and deletes outside the purge.
  - "Download my data" includes the member's strikes. Checks: assert-checks section 9.

- Item 3, database and server (Coco): migration `20261127_13_policy3_appeals_counter_notices.sql`,
  mirrored in `supabase/schema.sql` and the 4 parts. Needs 03, 08, 11 and 12 first.
  - Appeal window: `appeal_window_months` (6, never under 6) from the day the person was told.
    `file_appeal` (warnings) now refuses late appeals; member copyright appeals (strike or
    removal) and the notice sender's appeal (one-time emailed link, only its hash stored) too.
  - Content states: `content_states` (under_review / removed / restored; no row = live) and the
    append-only `content_state_events`. "Removed" hides the item (deleted_at, reason
    `copyright-notice`) and holds it: the trash purge skips its rows and stored files while
    it may still have to be put back (appeal window, open counter-notice or appeal).
  - Counter-notices (512(g)(3) fields): restore window fixed on receipt,
    `counter_notice_restore_min_business_days` (10) to `..._max_business_days` (14), both
    clamped to 10-14; business days per `business_day_rule`, `business_day_holidays`
    (US federal 2026-27 list, UNDECIDED: lawyer), `business_day_timezone` (America/New_York).
  - Restore is staff-confirmed, not automatic: only a person can check the inbox for a
    reported court action. The daily job (`process_takedown_timers`, run first in
    purge-trash) reminds the Creator: not forwarded after `sla_receipt_business_days`,
    window open, last day, appeals past `sla_appeal_reply_business_days`. It never restores.
  - Restoring after a counter-notice or a won member appeal clears the strike from that notice
    with item 2's `clear_copyright_strike` (`counter_notice_restore` / `appeal_overturned`).
  - SLA targets as settings (UNDECIDED): `sla_receipt_business_days` 1,
    `sla_clear_notice_action_business_days` 2, `sla_review_decision_business_days` 7,
    `sla_appeal_reply_business_days` 14, `sla_canadian_forward_business_days` 2.
  - Personal data: counter-notice details are readable only by the member who wrote them
    (RLS) and by the server for forwarding; they are emailed only to the notice sender, as
    512(g)(2)(B) requires. Notifications carry ids and dates only (asserted).
  - Retention: records outlive the erase (closing day stamped) and are purged after
    `takedown_record_retention_days` (365 since migration 14, never under 365).
  - Server: `POST /api/counter-notice` (member), `POST /api/copyright-appeal` (member or
    notice sender), `POST /api/moderation/takedown-cases` (Creator: decide, tell_sender,
    forward, report_suit, restore, end, decide_appeal). Emails use `src/lib/email/send.ts`
    (Brevo) with [DRAFT] texts. "Download my data" adds counter-notices, copyright appeals
    and item state history. Checks: assert-checks section 10.

- Retention 1 year (Carita, 27 Nov 16:34): migration `20261127_14_policy_retention_one_year.sql`
  sets `consent_retention_after_close_days`, `copyright_strike_retention_after_close_days`,
  `ban_hash_retention_days` and `takedown_record_retention_days` from 1095 to 365. Only rows
  still at 1095 change (a value set by hand is kept; a hand-set 1095 cannot be told apart
  and becomes 365). The 365-day floor stays. Migrations 11-13 are unchanged; schema.sql now
  inserts 365. Same migration (Leo's rules section 0.5): item 3's records (counter-notices,
  copyright appeals, item states and their history) have no foreign keys, so the 30-day
  account erase never deletes them; it stamps the closing day (now also on item states and
  history). The purge deletes members' records only 365 days after the account closed,
  never while it is open; notice senders' appeals 365 days after our decision.
  Checks: assert-checks sections 11 and 11b.

- Leo section 0.5, older moderation tables (migration `20261127_15_policy_moderation_records_one_year.sql`):
  reports, appeals, warnings, restrictions, item notices and activity-log entries about an
  account are copied whole into `moderation_archive` whenever a row is deleted (triggers),
  including the 30-day account erase. The live tables, foreign keys and features are
  unchanged, so queues still drop an erased account's rows. Each archived row has the
  account it is about and that account's closing day; `purge_closed_moderation_records()`
  (daily purge-trash) deletes it `moderation_record_retention_after_close_days` (365;
  1095 if missing; never under 365) after closing, or after archiving if it is about nobody.
  Notices on an item erased for good are archived with the item's author. Members cannot
  read the archive; the Creator can with `list_moderation_archive(user)`. Checks: section 12.

- Item 4, clearly baseless notices (migration `20261127_16_policy4_baseless_notices.sql`):
  `notifier_misuse_records`, sender recognised by the keyed email hash (BAN_HASH_SECRET, method
  `ban_email_hash_method`). The Creator marks a notice baseless with a reason
  (`POST /api/moderation/notifier-misuse`): an open notice is rejected; the first record is a
  warning, any later one a suspension for `baseless_notice_suspension_days` (decided by
  Carita 27 Nov 5:03 PM: 90 days); the sender is emailed ([DRAFT]). A notice we acted on cannot be marked.
  The takedown form still stores a suspended sender's notice (a complete US notice may still be
  acted on; urgent safety reports still handled) but flags it (`sender_suspended`) and opens no
  report. Members who send baseless reports/appeals: existing warnings/restrictions.
  Retention (Carita: 1 year after our decision): misuse records after
  `baseless_notice_record_retention_days` (365) from the decision or the end of the suspension,
  whichever is later; notice senders' name, email, address, signature (and the name in the
  linked report) are erased `notice_sender_record_retention_days` (365) after our decision,
  unless a counter-notice or appeal about it is still open; the rest of the notice stays with
  the member's case record. Both fall back to 1095, never under 365. Checks: section 13.
- Item 5, 18+ only (migration `20261127_17_policy5_adults_only.sql`): hub setting
  `minimum_signup_age` (18; never under 18 here, since 13-17 needs Leo's section 5 rules,
  undecided). `handle_new_user` refuses any new account whose `age_attested_min` is missing or
  under it; the "Before User Created" hook refuses first with a plain message. Accounts the
  server makes (the AOEhub system account) carry app_metadata `aoe_created_by_server: true`
  and are exempt; an account added by hand in the dashboard needs user metadata
  `{"age_attested_min": 18}`. Only the confirmed age and time are stored, no birth date.
  Existing accounts keep their 13+ record. Before this change, sign-up sent 13, the
  `profiles` check was >= 13, and `signup.agree` said 13+; the sign-up form now uses one
  18+ agreement box and sends `age_attested_min: 18`. No country-specific or UK
  age check exists anywhere in code or schema. Checks: section 14 (test users now confirm 18).

- Item 9, Canadian notice and notice (migration `20261127_18_policy9_canadian_notice_and_notice.sql`):
  `canadian_notice_records` (no foreign keys, so the 30-day account erase does not touch it).
  The Creator starts it for a Canadian-only notice after confirming it has no settlement offer
  and no demand for money or personal information (otherwise refused); the server emails the
  notice to the member, then tells the sender (forwarded, or why not); no fee; nothing removed.
  The identifying record (account id + the email the notice went to) is kept
  `canadian_notice_retention_months` from receipt: 12 by default (Carita 17:15, kept as proof; the
  email is approved), never under the legal 6; `canadian_notice_suit_retention_months` (12, never
  under 12) if the sender reports a court action within 6 months of receipt.
  Reminder after `sla_canadian_forward_business_days` (2, item 3). API `POST /api/moderation/canadian-notices`.
  Checks: section 15.
- Item 10, erasure tombstones (migration `20261127_19_policy10_erasure_tombstones.sql`):
  `erasure_tombstones` holds the table, the row's id(s) and the time only (no personal data).
  Written by triggers on every erasure (21 tables), account closure, trash move and notice-sender
  details erasure; re-opening an account or un-trashing removes the tombstone. Kept
  `erasure_tombstone_retention_days` (365, never less = the oldest backup), deleted by the daily
  job. `private.reapply_erasures(backup_time, dry_run)` + `private.export/import_erasure_tombstones`
  are run by a person after a restore, never by a job or the server (not callable by
  service_role). Steps: `RESTORE.md` (RECOVERY.md, private, points to it). Checks: section 16.
- Timers audit (Carita 17:04; migration `20261127_20_policy_timers_end_by_themselves.sql`).
  Each check compares a stored time with now(); the daily job only deletes old rows and sends
  reminders. Checks: section 17 (fakes the passing of time).
  | Timer | How it ends | Changed? |
  |---|---|---|
  | Baseless-notice suspension (90 d) | `suspended_until > now()` in `notice_sender_status` | no |
  | Strikes (12-month window) | `active_strike_count`: `created_at` within the window | no |
  | Ban hash (365 d) | `ban_ends_at`, or `closed_at` + `ban_hash_retention_days`, vs now() | YES (no-end bans lasted until the purge) |
  | Restrictions | `ends_at > now()` in `is_restricted` | no |
  | Warning counts (180 d) | `created_at` window | no |
  | Appeal windows (6 months) | `window_ends_at` / `sender_appeal_ends_at` / `appeal_window_end()` vs now() | no |
  | Takedown hold on removed items | `takedown_hold_active`: `changed_at` within the appeal window | no |
  | Counter-notice restore (10-14 business days) | Carita decides; reminders: open, last day (once), overdue every 7 d | YES (overdue reminder added) |
  | Account close at the strike limit | Carita decides; reminder every 7 d while waiting | YES (weekly reminder added) |
  | Canadian notice records + email (12 months from receipt) | `retain_until` stored; the daily purge deletes the row (with the email) once it has passed | yes (17:15: 12 by default) |
  | 1-year record purges, tombstones (365 d) | daily job deletes rows past their stored time; nothing depends on the rows still existing | no |
  | Account suspension (Creator) | no end date: not time-limited, lifted by the Creator | no |

## Waiting

- Item 1, UI wording (Freebuff): task A DONE (Freebuff, reviewed and committed f4868b7, 27 Nov
  17:16: separate 18+ and consent boxes, Privacy shown). Task B DONE (Freebuff, 6aa7971, 17:41:
  re-agree screen summary, tick box, Privacy notice).
  Drafts: `freebuff-tasks/item1-*.md` (outside the repo). Coco checks each commit after.
- Item 2, UI (Freebuff): task C DONE (e84b9f2, 17:53): "Copyright strikes" card in the Creator
  panel.
  Draft: `freebuff-tasks/item2-creator-strikes-card.md`.
- Item 2, before go-live (Carita's yes, live settings): set `BAN_HASH_SECRET` and
  `BEFORE_USER_CREATED_HOOK_SECRET` on the host, and switch on the Supabase "Before User
  Created" HTTP hook with the URL above. Until then a closed member's email is not blocked
  at sign-up, and the Creator cannot close an account through the strike card.
- Item 2, later items: strikes are given by hand for now; item 6 (takedown flow) should call
  the same API when a notice is acted on, and item 3 adds the strike appeal (6 months) and
  the statement of reasons to the member.
- Item 3, UI (Freebuff): task D DONE (9d5661b, 18:06): counter-notice form page. Task E DONE
  (67209c6 as returned + 039c4e3 Coco fixes, 23:47): "Copyright" section with timers on
  `/appeal`. Task F DONE (c2b2d2e as returned + 890d1f3 Coco fixes, 15:43 28 Nov):
  "Copyright notices and counter-notices" card in the Creator panel. Task G DONE (8aab125 as returned + c59eb35 Coco fix, 28 Nov): public
  `/copyright/appeal?notice=&token=` page for the notice sender's appeal (needs no sign-in; calls
  `/api/copyright-appeal`; one fix: a network failure no longer leaves Send stuck). Task H went to Muse
  instead (see item 4).
  Task J DONE (28 Nov, Muse (Meta AI)): the member appeal card now reads
  `copyright_appeal_window_months()` (migration 22, file only) so "appeal until" follows the
  real `appeal_window_months` setting (6 to 24, default 6). Drafts: `freebuff-tasks/item3-*.md`.
- Item 3, before go-live: `BREVO_API_KEY` and `SITE_URL` must be set for forwarding and the
  sender's appeal link (already used elsewhere). Lawyer: holiday list, SLA targets, email texts.
- Item 6 (takedown intake) should call `takedown-cases` action `decide` and item 2's strike API.
- Item 4, UI: task H DONE (28 Nov, built by Muse (Meta AI), not Freebuff: 0f40187 as returned +
  f090ebf Coco fix + 2eda5b7 the 2 CreatorClient lines): "Notice senders" card in the Creator
  panel. Coding builds now go to Muse through Carita's Google Drive folder "Muse Inbox".
  Draft: `freebuff-tasks/item4-creator-notifier-card.md`.
- Item 4: `baseless_notice_suspension_days` is 90 (Carita, 27 Nov 5:03 PM). Item 4 needs
  `BAN_HASH_SECRET` (item 2) to recognise senders; without it the form skips the check.
- Item 5, UI (Freebuff): task A2 DONE (d2a29cb, 17:41): the sign-up form sends `age_attested_min: 18`.
  Draft: `freebuff-tasks/item5-signup-sends-18.md`. DEPLOY ORDER: A2 must ship in the same
  deploy as (or before) the hook change, and migration 17 runs only after that deploy;
  otherwise every sign-up is refused. If migration 11 is ever re-run, run 17 again.
- Item 5, Carita: existing members confirmed 13+, not 18+; ask them to re-confirm or not?
  `signup.agree` is now the single 18+ agreement box (Carita, 29 Nov); the old 13+ wording is gone.
  Dropping the UK age check (Leo section 0) waits for her yes; there is none in code today.
- Item 9, UI: task I DONE (28 Nov, built by Muse (Meta AI): b104031 as returned + 3b2052d
  the 2 CreatorClient lines, after H). "Canadian notices" card in the Creator panel.
  Draft: `freebuff-tasks/item9-creator-canadian-card.md`. Lawyer: the [DRAFT] forward and
  sender emails. After forwarding, the Creator still records the notice decision as usual.
- Item 10, before go-live: add the RESTORE.md steps to the restore drill; no settings needed.
- Final wording for all of the above: Leo's updated drafts (placeholders say [DRAFT]).

## Notes for later items

- Retire `accept_terms()` and the old `terms_acceptances` table after the deploy (they are
  kept only so the old code keeps working until then).
- Do not publish a material Terms/Copyright version before the new code is live.
- To change the retention: update `hub_settings` key `consent_retention_after_close_days`
  (SQL editor). It is not in the Creator panel yet.

- EU/EEA/UK sign-up country list: task K DONE (28 Nov, Muse (Meta AI), 80bd500): migration 21
  `signup_blocked_countries` (31 codes; Isle of Man, Jersey and Guernsey left off on purpose)
  and a server-only reader, mirrored in schema.sql; sign-up page shows `signup.regionBlocked`
  ([DRAFT] wording) when the error is `region_blocked`. The live hook stays off until Carita
  says yes. Local SQL tests are in assert-checks.sql but were not run here (no Postgres on
  this computer). Task L DONE (29 Nov, Muse (Meta AI), 2f1f0b1, plus Coco fix): local
  `countryForIp` helper, a node test, and a country step in the Before User Created hook
  (between the age check and the ban check; server-created accounts skip it). Coco changed
  the hook to read the address only from Supabase's `metadata.ip_address`, not from
  `user_metadata` or `app_metadata` (a client could set those). The live hook stays off.
  DB-IP "IP to Country Lite" (November 2026 CSV) is on this computer only, outside the
  git tree, at `/workspace/aoe-hub-data/dbip-country-lite.csv.gz` (symlink to the dated
  file). `GEO_COUNTRY_FILE` is set in `.env.local` (not committed); the path is
  documented as a comment in `.env.example`. The site footer now shows the CC-BY 4.0
  credit ("IP Geolocation by DB-IP", linked to https://db-ip.com) in en, zh-CN and
  zh-TW. The live hook stays off until Carita says yes. No push.

- About page (29 Nov, Carita approved Peter's final text): placeholder replaced in
  `content/policies/about.en.md` and `about.zh-CN.md`; added `about.zh-TW.md`.
  The loader uses `{slug}.zh-TW.md` when that file exists; other slugs still
  convert from zh-CN. Local only, no push. The page says accounts are 18+ and
  the public site is https://aoe.ai; the contact email stays info@aoe.name.
  Live Terms and Privacy still say 13+ (Leo will send the wording). Do not push
  until those go live together.

- Sign-up wording (29 Nov, Carita approved 18+ everywhere, then one tick box):
  the form now has one `signup.agree` checkbox (Leo's wording in en, zh-CN and
  zh-TW, with clickable Terms and Copyright links) and a separate, non-tick
  `signup.privacyNotice` line. `signup.ageBox` and `signup.consentBox` are no
  longer used or present. Ticking the box still sends `age_attested_min: 18` and
  `accepted_terms: true`; the button stays off until it is ticked. Server-side
  18+ and consent checks are unchanged. `policyUpdate.consentBox` was not
  touched. The [DRAFT] prefix on `signup.privacyNotice` was left, because Leo's
  18+ notice is "Read our [Privacy Policy] to see how we use your information,"
  which does not match the current key. Local only, no push.

- DB-IP file and CC-BY credit (29 Nov, Carita approved, this computer only): see the
  note under the EU/EEA/UK country step. Local lookups: 8.8.8.8 → US, 193.99.144.80
  (heise.de) → DE, 212.58.244.26 (bbc.co.uk) → GB; private and unknown addresses
  return null (allow). The live hook, migrations and push still wait for Carita's yes.

- Terms and Privacy (29 Nov, Leo's wording, Carita approved 18+): the short live
  `content/policies/terms.en.md` / `terms.zh-CN.md` now say accounts are 18 or
  older (parent/guardian wording removed) and open the guest/public-page lines
  with Leo's §2.4 text (adults only; no pages made for children; guests cannot
  post, download or use AI). Privacy lines 13 and 52 now say "I am 18 or older"
  and do not offer child or parent-managed accounts. Official-site comment
  examples use play.aoe.ai; contact email stays info@aoe.name. Sign-up is still
  two boxes (ageBox + consentBox); merging them and renaming policy titles
  wait for Carita. Local only, no push.

- Thomas retest 4 (29 Nov): AOE-APP-01 fixed — `/appeal` CopyrightCasesCard now
  adds months in UTC (`src/lib/moderation/appeal-window.ts`), matching
  `private.appeal_window_end()` / `make_interval`, and shows the date as UTC
  with a (UTC) label in en, zh-CN and zh-TW. The server does not already return
  the end date to this page. Tests: `node --test scripts/tests/appeal-window.test.mjs`.
  AOE-POL-01 and AOE-POL-02 fixed in the policy markdown renderer (`*italic*`
  and bare `https://` autolinks; no raw HTML). AOE-GEO-01 is info only; no code
  change (design to confirm with Carita). Local only, no push.

- Hub AI is members-only (29 Nov, Carita, to match Leo's Terms §2.4): signed-out
  requests to `/api/ai/chat`, `/api/translate`, `/api/policy-translate` and
  `/api/i18n/add` return 401 `sign_in_required` before any provider call.
  The chat bubble shows a sign-in prompt instead of the guest Turnstile/chat.
  Language add and policy "translate into my language" also ask for sign-in
  first. `/api/ai/key` was already members-only; `/api/i18n/languages` and
  `/api/i18n/strings` only read stored strings (no AI call). Local only, no push.

- AOE-SIGNUP-01 (29 Nov, Thomas, Low): a crafted sign-up with age 18 but
  accepted_terms missing, false, 1 or "True" no longer creates an account
  without a consent record. The Before User Created hook returns 400
  `terms_not_accepted` unless accepted_terms is the boolean true or the exact
  string "true" (server-created accounts still skip this, like the age check).
  Migration 23 makes `handle_new_user` raise the same way; mirrored in
  schema.sql and the parts; assert-checks.sql section 18 covers the cases
  inside begin/rollback. The normal sign-up page already sends
  accepted_terms: true. The migration is local only and was not applied live.
  No push.

## Next

- Thomas tests the Muse cards (Notice senders, Canadian notices), the appeal window,
  the EU/UK block and the country step, all locally only. The live hook stays off
  until Carita says yes.
- Other Section 0 changes stay plan-only, in `COCO-SECTION0-PLAN.md` (outside the repo),
  until Carita says yes.
