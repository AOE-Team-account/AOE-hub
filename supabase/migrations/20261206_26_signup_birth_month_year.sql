-- Sign-up age screen (Carita via Peter, 6 Dec 2026): the 18+ confirm box is replaced by a
-- neutral birth month and year question with a minimum age of 13.
-- NOT APPLIED to any database. Needs Carita's yes, and goes live TOGETHER with the new
-- sign-up form: until both are live, sign-ups from the other version are refused (fail closed).
-- Must run AFTER 17 and 23 (it replaces handle_new_user and minimum_signup_age from them).
-- Safe to run more than once. Re-running 17 or 23 afterwards would bring back the 18+ rule.
--  * The form sends user metadata birth_month (1-12) and birth_year. Missing, invalid, future
--    or more-than-120-years-back dates are refused, and so is anyone who has not reached the
--    minimum age (the whole birthday month counts). Only "old enough" is kept: profiles.
--    age_attested_min gets the minimum age and age_attested_at the time. The birth month and
--    year are then removed from sign-up metadata, so they are not kept.
--  * minimum_signup_age (hub setting) now defaults to 13 with a floor of 13. A stored 18 (the
--    old default) is changed to 13; any other value Carita set is kept.
--  * Accounts the hub's own server creates (aoe_created_by_server = true) are exempt, as before.
update public.hub_settings set value = '13'::jsonb where key = 'minimum_signup_age' and value = '18'::jsonb;
insert into public.hub_settings (key, value) values ('minimum_signup_age', '13'::jsonb)
on conflict (key) do nothing;

create or replace function public.minimum_signup_age()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select private.int_setting('minimum_signup_age', 13, 13, 120);
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_age integer;
  v_min integer := private.int_setting('minimum_signup_age', 13, 13, 120);
  v_lang text;
  v_server boolean := coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') = 'true';
  v_m integer;
  v_y integer;
  v_now integer := extract(year from now() at time zone 'utc')::integer * 12 + extract(month from now() at time zone 'utc')::integer;
begin
  if not v_server then
    -- The sign-up form records a birth month and year, and terms acceptance, as metadata.
    v_m := case when (new.raw_user_meta_data ->> 'birth_month') ~ '^[0-9]{1,2}$' then (new.raw_user_meta_data ->> 'birth_month')::integer end;
    v_y := case when (new.raw_user_meta_data ->> 'birth_year') ~ '^[0-9]{4}$' then (new.raw_user_meta_data ->> 'birth_year')::integer end;
    if v_m is null or v_y is null or v_m < 1 or v_m > 12
       or v_y * 12 + v_m > v_now                       -- a future date
       or v_y < extract(year from now() at time zone 'utc')::integer - 120
       or v_now < (v_y + v_min) * 12 + v_m then         -- not yet at the minimum age
      raise exception 'Sorry, we can''t create an account for you right now.' using errcode = '22023';
    end if;
    if (new.raw_user_meta_data ->> 'accepted_terms') is distinct from 'true' then
      raise exception 'You must accept the Terms of Use to create an account.' using errcode = '22023';
    end if;
    v_age := v_min;
  end if;

  -- Birth month and year were only needed for the check above. Drop them so they
  -- are not kept in sign-up metadata, the access token, or later account updates.
  -- Safe here: this trigger is AFTER INSERT, so the update does not run it again.
  if new.raw_user_meta_data ? 'birth_month' or new.raw_user_meta_data ? 'birth_year' then
    update auth.users
       set raw_user_meta_data = raw_user_meta_data - 'birth_month' - 'birth_year'
     where id = new.id;
    new.raw_user_meta_data := new.raw_user_meta_data - 'birth_month' - 'birth_year';
  end if;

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
