-- The Terms are now called "Terms of Use". Renames the reason labels (and the note) in
-- public.moderation_reasons that still say "Terms and Conditions".
-- NOT APPLIED to any database. Needs Carita's yes. Goes live AFTER migration 27, together
-- with the code of this branch (the app's own reason names are in src/lib/i18n/*.json).
-- Safe to run more than once: only rows that still contain the old text are changed.
-- (moderation_reasons has only label and note, both English; the Chinese names live in the app's i18n files.)
update public.moderation_reasons
   set label = replace(label, 'Terms and Conditions', 'Terms of Use'),
       note = replace(note, 'Terms and Conditions', 'Terms of Use')
 where label like '%Terms and Conditions%' or note like '%Terms and Conditions%';
