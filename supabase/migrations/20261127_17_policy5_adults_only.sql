-- Policy item 5 (Carita, 27 Nov 2026): accounts are 18+ only by default.
-- DEPLOY ORDER: first deploy the code where the sign-up form sends
-- age_attested_min: 18 (Freebuff task A2), THEN run this migration. Run before
-- that, every sign-up from the old form (which sends 13) is refused.
-- Must run AFTER 03, 08, 11 and 12 (handle_new_user from 11, int_setting from 12).
-- Re-running 11 afterwards would bring back the 13+ sign-up; run 17 again after it.
-- Safe to run more than once; never overwrites a setting Carita changed.
-- Mirrors supabase/schema.sql (the "18+ only" section near the end).

-- Same default privileges as migrations 03 and 08: new functions are server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Accounts are 18+ only by default (policy item 5; Carita's decision of 27 Nov
-- 2026; Leo's rules section 5: Terms 2.1-2.2, Privacy 11.1).
--  * minimum_signup_age (hub setting, 18; never under 18 here: allowing 13-17
--    would first need the parental-consent rules in Leo's section 5, which are
--    UNDECIDED and not built).
--  * Every new account must carry the sign-up form's age confirmation
--    (age_attested_min) at or above that age, or the database refuses to create
--    it. The Supabase "Before User Created" hook checks the same first, so the
--    person sees a plain message (/api/auth-hooks/before-user-created).
--  * Accounts the hub's own server creates (the AOEhub system account) are marked
--    with app_metadata aoe_created_by_server = true, which only the server can set,
--    and are not checked. An account added by hand in the Supabase dashboard needs
--    user metadata {"age_attested_min": 18}.
--  * Only the confirmed minimum and the time are stored (profiles.age_attested_min,
--    age_attested_at): no birth date. Existing accounts keep their old 13+ value.
-- ============================================================================
insert into public.hub_settings (key, value) values ('minimum_signup_age', '18'::jsonb)
on conflict (key) do nothing;

create or replace function public.minimum_signup_age()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select private.int_setting('minimum_signup_age', 18, 18, 120);
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_age integer;
  v_min integer := private.int_setting('minimum_signup_age', 18, 18, 120);
  v_lang text;
begin
  -- The sign-up form records an age confirmation and terms acceptance as metadata.
  v_age := case when (new.raw_user_meta_data ->> 'age_attested_min') ~ '^[0-9]{1,3}$'
                then (new.raw_user_meta_data ->> 'age_attested_min')::integer end;
  if coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') <> 'true'
     and (v_age is null or v_age < v_min) then
    raise exception 'Accounts are only for people aged % or older.', v_min using errcode = '22023';
  end if;
  if v_age is not null and v_age < 13 then v_age := null; end if;

  insert into public.profiles (id, name, age_attested_min, age_attested_at)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
          v_age, case when v_age is not null then now() end);

  -- One "I agree" box at sign-up covers the Terms and the Copyright and Takedown
  -- Policy (policy item 1). The CURRENT versions are recorded (never versions the
  -- browser sends), with the screen language when the form sends a valid one.
  if (new.raw_user_meta_data ->> 'accepted_terms') = 'true' then
    v_lang := new.raw_user_meta_data ->> 'ui_language';
    if v_lang is not null and (length(v_lang) > 35 or v_lang !~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$') then v_lang := null; end if;
    insert into public.consent_records (user_id, terms_version, copyright_version, method, ui_language)
    select new.id, t.v, c.v, 'signup', v_lang
      from (select private.current_policy_version('terms') as v) t,
           (select private.current_policy_version('copyright') as v) c
     where t.v is not null and c.v is not null;
  end if;
  return new;
end;
$$;

revoke execute on function public.minimum_signup_age() from public, anon, authenticated;
grant execute on function public.minimum_signup_age() to service_role;
revoke execute on function public.handle_new_user() from public, anon, authenticated;


-- Checks (expect 18, f):
--   select public.minimum_signup_age() -- as service_role, or:
--   select value from public.hub_settings where key = 'minimum_signup_age';
--   select has_function_privilege('anon', 'public.minimum_signup_age()', 'execute');
