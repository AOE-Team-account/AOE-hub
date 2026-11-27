# Restoring the database from a backup (and applying deletions again)

Not secret (no keys or personal data), but internal. Policy item 10 (Privacy 13 and 13.2):
**if a backup is restored, deletions must be applied again.** Only Carita (or someone she
names) does this, by hand, in the Supabase SQL editor. No job or server route ever does it.

## What makes it work

- Every erasure writes a **tombstone** in `public.erasure_tombstones`: the table, the row's
  id(s) and the time. **No names, emails or content.** Tombstones are also written when an
  account is closed, an item goes to the trash, or a notice sender's details are erased.
- Tombstones are kept 365 days (`erasure_tombstone_retention_days`, never less), as long as
  the oldest backup (nightly for 30 days, then weekly for a year). The daily job then deletes them.
- A restore puts back an OLD copy of the tombstone table too, so the newer tombstones have to
  be saved **before** restoring (step 2).

## Steps

1. **Stop changes.** Pause the GitHub Actions scheduled jobs (`scheduled-jobs.yml`,
   `backup-database.yml`) and put the site in maintenance, so nothing new is written.
2. **Save the newer tombstones** (only if the current database still works). In the SQL
   editor, with the backup's time (the backup file's date, 09:00 UTC; when unsure, use an
   EARLIER time, as it is safe to apply a deletion twice):
   ```sql
   select private.export_erasure_tombstones('2026-12-01 09:00:00+00');
   ```
   Copy the result (one JSON text) into a private file outside the repo. It holds ids
   only. If the database is lost completely, skip this: the deletions the daily purge job
   makes by itself (30-day trash, 1-year records) will happen again on its next run, but
   account closures and trash moves since the backup cannot be recovered.
3. **Restore** the backup (Backblaze file, decrypted with the offline `age` key; see
   RECOVERY.md, which is private and kept out of git), then do its `kb_chunks` steps.
4. **Put the saved tombstones back** (paste the JSON from step 2 between the quotes):
   ```sql
   select private.import_erasure_tombstones('[...]'::jsonb);
   ```
5. **Dry run** (changes nothing; shows how many rows each kind would change):
   ```sql
   select * from private.reapply_erasures('2026-12-01 09:00:00+00', true);
   ```
6. **Apply** (the same time as in step 2):
   ```sql
   select * from private.reapply_erasures('2026-12-01 09:00:00+00', false);
   ```
   Running it again shows 0 changed rows. That's the check.
7. **Files:** stored files (R2, Supabase Storage) are not in the database backup. A restored
   row whose file is already gone shows a missing file; the next daily purge removes the
   row if it was due anyway.
8. Turn the scheduled jobs and the site back on. Then run the daily purge job once by hand
   (`POST /api/cron/purge-trash` with the cron token), so the time-based deletions are
   applied again at once.

## Notes

- Things that are re-applied: accounts erased, accounts closed, items trashed or erased,
  "I agree" records, strikes and banned hashes, moderation and takedown records, notice
  senders' details, Canadian notice records, misuse records.
- A re-opened account or an item taken back out of the trash removes its tombstone, so it
  is not closed or trashed again.
