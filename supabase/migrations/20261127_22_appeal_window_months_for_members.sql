-- Appeal window in months, shown to members on copyright cases.
-- Reads the appeal_window_months setting (default 6, clamped to 6..24).
-- Safe to run more than once: create or replace only, no inserts or updates.
create or replace function public.copyright_appeal_window_months()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select private.int_setting('appeal_window_months', 6, 6, 24);
$$;
revoke execute on function public.copyright_appeal_window_months() from public, anon;
grant execute on function public.copyright_appeal_window_months() to authenticated;
-- Checks:
--   select public.copyright_appeal_window_months();
--   select has_function_privilege('authenticated', 'public.copyright_appeal_window_months()', 'execute');
