-- 20261206_25_ui_string_tries.sql
-- Carita's Dec 6, 2026 follow-up: mend AI-added languages. Keeps count of how often
-- an interface string failed the placeholder/tag check, so a key is retried a limited
-- number of times (3) and not forever. Written for review: NOT applied to any
-- database from this branch. Safe to run more than once. Run after 24.
--
-- Also adds the rest-period table and two small atomic counters (retest 19: unusable AI
-- answers count against the allowance, and three in a row rest a language for 30 minutes).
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

-- Rest period for a language whose AI answers keep being unusable: after 3 unusable
-- answers in a row the mending step leaves that language alone for 30 minutes.
create table if not exists public.ui_fill_rest (
  lang text primary key references public.ui_languages (code) on delete cascade,
  bad_runs integer not null default 0,
  rest_until timestamptz
);
alter table public.ui_fill_rest enable row level security;

revoke all on public.ui_string_tries, public.ui_fill_rest from anon, authenticated;

-- Adds one failed check to each key in one statement (parallel calls cannot lose a count).
create or replace function public.bump_ui_string_tries(p_lang text, p_keys text[])
returns void
language sql
volatile
set search_path = public
as $$
  insert into public.ui_string_tries (lang, key, tries, last_try)
  select p_lang, k, 1, now() from unnest(p_keys) as k
  on conflict (lang, key) do update set tries = public.ui_string_tries.tries + 1, last_try = now();
$$;

-- Notes whether the AI's answer for a language was usable. Three unusable answers in a
-- row start a 30 minute rest; a usable answer clears the count. Atomic.
create or replace function public.note_ui_fill_outcome(p_lang text, p_usable boolean)
returns void
language sql
volatile
set search_path = public
as $$
  insert into public.ui_fill_rest (lang, bad_runs, rest_until)
  values (p_lang, case when p_usable then 0 else 1 end, null)
  on conflict (lang) do update set
    bad_runs = case when p_usable then 0
                    when public.ui_fill_rest.bad_runs + 1 >= 3 then 0
                    else public.ui_fill_rest.bad_runs + 1 end,
    rest_until = case when p_usable then null
                      when public.ui_fill_rest.bad_runs + 1 >= 3 then now() + interval '30 minutes'
                      else public.ui_fill_rest.rest_until end;
$$;

revoke all on function public.bump_ui_string_tries(text, text[]) from public, anon, authenticated;
revoke all on function public.note_ui_fill_outcome(text, boolean) from public, anon, authenticated;

insert into public.hub_settings (key, value) values
  ('ui_fill_daily_cap', '60'::jsonb)
on conflict (key) do nothing;

-- Checks:
--   select count(*) from public.ui_string_tries;                 -- 0 on a fresh run
--   select has_table_privilege('anon', 'public.ui_string_tries', 'select');  -- false
--   select has_function_privilege('anon', 'public.note_ui_fill_outcome(text, boolean)', 'execute');  -- false
