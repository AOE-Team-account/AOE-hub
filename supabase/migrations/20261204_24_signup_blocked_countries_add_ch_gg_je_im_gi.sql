-- 20261204_24_signup_blocked_countries_add_ch_gg_je_im_gi.sql
-- Carita's Dec 4–5, 2026 decisions: the sign-up region block also covers
-- Switzerland (CH); the Crown Dependencies / Gibraltar: Guernsey (GG), Jersey (JE),
-- Isle of Man (IM) and Gibraltar (GI); the EU areas with their own ISO codes:
-- Åland (AX), French Guiana (GF), Guadeloupe (GP), Martinique (MQ), Réunion (RE),
-- Mayotte (YT) and Saint-Martin (MF). The United Kingdom is always the code GB, never UK.
-- Safe to run more than once. File only: never applied live from this branch.
-- Must run AFTER 21 (which created the setting and the function).
--
-- The list lives in the hub_settings row 'signup_blocked_countries' and the function
-- below reads it. So this migration (1) inserts the full default list (43 codes) if the
-- row is missing, (2) adds the twelve new codes (CH, GG, JE, IM, GI, AX, GF, GP, MQ, RE,
-- YT, MF) to an existing array without removing any code already there, so the list
-- ends with 43 codes in total, and (3) re-creates the function with the same security
-- settings.
-- A setting that is not an array is left alone (the function returns an empty list for it).

insert into public.hub_settings (key, value) values ('signup_blocked_countries', '["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB","CH","GG","JE","IM","GI","AX","GF","GP","MQ","RE","YT","MF"]'::jsonb)
on conflict (key) do nothing;

update public.hub_settings
set value = (
  select to_jsonb(array_agg(code order by code))
  from (
    select distinct upper(btrim(x)) as code
    from (
      select jsonb_array_elements_text(value) as x
      union all
      select unnest(array['CH','GG','JE','IM','GI','AX','GF','GP','MQ','RE','YT','MF'])
    ) elems
    where upper(btrim(x)) ~ '^[A-Z]{2}$'
  ) codes
)
where key = 'signup_blocked_countries'
  and jsonb_typeof(value) = 'array';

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
--   select public.signup_blocked_countries();   -- 43 codes, includes CH GG JE IM GI AX GF GP MQ RE YT MF GB, no UK
--   select has_function_privilege('anon', 'public.signup_blocked_countries()', 'execute');  -- false
