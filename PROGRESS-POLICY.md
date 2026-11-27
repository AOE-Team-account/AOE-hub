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

## Carita's decisions (27 Nov 2026)

- Accounts are 18+ only, as the default setting (item 5, not started).
- Liability cap: CAD $50 (policy text, later).
- Governing law: British Columbia (policy text, later).
- Upload licence: non-commercial use only (policy text, later).

## Done

- Step 0: this note.

## Next

- Item 1: consent records (migration 11).
