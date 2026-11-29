-- AOE-SIGNUP-01: refuse a sign-up unless accepted_terms is true (boolean or the
-- exact string "true"). Fail-closed, like the age check. Server-created accounts
-- (app_metadata aoe_created_by_server = true) skip this, the same way they skip
-- the age check. The Before User Created hook checks the same first.
-- Must run AFTER 17 (the current handle_new_user). Safe to run more than once.
-- Never applied live from this branch. Mirrors supabase/schema.sql.

-- Same default privileges as earlier policy migrations: new or replaced
-- functions stay server-only unless a later grant says otherwise.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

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
  if coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') <> 'true'
     and (new.raw_user_meta_data ->> 'accepted_terms') is distinct from 'true' then
    raise exception 'You must accept the Terms of Use to create an account.' using errcode = '22023';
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

revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Checks (expect the sign-up to be refused unless accepted_terms is true):
--   insert into auth.users (id, email, raw_user_meta_data) values
--     (gen_random_uuid(), 'no-terms@example.com', '{"name":"T","age_attested_min":18}');
--   insert into auth.users (id, email, raw_user_meta_data) values
--     (gen_random_uuid(), 'ok-terms@example.com', '{"name":"T","accepted_terms":true,"age_attested_min":18}');
