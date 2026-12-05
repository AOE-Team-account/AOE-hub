-- 20261206_25_ui_string_tries.sql
-- Carita's Dec 6, 2026 follow-up: mend AI-added languages. Keeps count of how often
-- an interface string failed the placeholder/tag check, so a key is retried a limited
-- number of times (3) and not forever. Written for review: NOT applied to any
-- database from this branch. Safe to run more than once. Run after 24.
--
-- Also records the daily allowance for the mending step (chunks of 40 strings per
-- day, 60 by default; the code uses 60 when the row is missing).

create table if not exists public.ui_string_tries (
  lang text not null references public.ui_languages (code) on delete cascade,
  key text not null,
  tries integer not null default 0,
  last_try timestamptz not null default now(),
  primary key (lang, key)
);
alter table public.ui_string_tries enable row level security;

revoke all on public.ui_string_tries from anon, authenticated;

insert into public.hub_settings (key, value) values
  ('ui_fill_daily_cap', '60'::jsonb)
on conflict (key) do nothing;

-- Checks:
--   select count(*) from public.ui_string_tries;                 -- 0 on a fresh run
--   select has_table_privilege('anon', 'public.ui_string_tries', 'select');  -- false
