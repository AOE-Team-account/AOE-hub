-- 20261127_21_signup_blocked_countries.sql
-- Safe to run more than once: the insert does nothing when the
-- signup_blocked_countries setting already exists, so a changed
-- list is never overwritten, and the function is created or replaced.

insert into public.hub_settings (key, value) values ('signup_blocked_countries', '["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB"]'::jsonb)
on conflict (key) do nothing;

create or replace function public.signup_blocked_countries()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select array_agg(code order by code)
      from (
        select distinct upper(btrim(x)) as code
        from (
          select jsonb_array_elements_text(value) as x
          from public.hub_settings
          where key = 'signup_blocked_countries'
            and jsonb_typeof(value) = 'array'
        ) elems
        where upper(btrim(x)) ~ '^[A-Z]{2}$'
      ) codes
    ),
    '{}'::text[]
  );
$$;

revoke execute on function public.signup_blocked_countries() from public, anon, authenticated;
grant execute on function public.signup_blocked_countries() to service_role;

-- Checks:
--   select public.signup_blocked_countries();
--   select has_function_privilege('anon', 'public.signup_blocked_countries()', 'execute');
