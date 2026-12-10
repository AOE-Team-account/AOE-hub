-- Weekly best-posts email (Carita via Peter, 11 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of this branch
-- (sign-up and policy-update boxes, /digest pages, /api/cron/weekly-digest and the weekly job in
-- scheduled-jobs.yml). Mirrors supabase/schema.sql (section "Migration 20261211_30").
-- Must run AFTER 26 (it replaces handle_new_user from 26) and 02 (private profile columns). Safe to run more than once.
--  * profiles.digest_opt_in (default FALSE: nobody is signed up unless the form said yes), digest_opt_in_at,
--    digest_country (two letters, its own pick for this email, never from the IP address), digest_parent_off
--    (a parent or guardian switched it off; the member cannot switch it back on), digest_last_sent_at.
--  * Unsubscribe and parent-off links are signed by the hub (HMAC), so no token table is needed.
--  * set_digest_prefs / digest_turn_off / digest_due_members / digest_mark_sent are server-only (service role).
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;

alter table public.profiles add column if not exists digest_opt_in boolean not null default false;
alter table public.profiles add column if not exists digest_opt_in_at timestamptz;
alter table public.profiles add column if not exists digest_country text;
alter table public.profiles add column if not exists digest_parent_off boolean not null default false;
alter table public.profiles add column if not exists digest_parent_off_at timestamptz;
alter table public.profiles add column if not exists digest_last_sent_at timestamptz;

alter table public.profiles drop constraint if exists profiles_digest_country_check;
alter table public.profiles add constraint profiles_digest_country_check check (digest_country is null or digest_country ~ '^[A-Z]{2}$');
-- A parent's "off" cannot be undone by the member: opt-in and parent-off can never both be true.
alter table public.profiles drop constraint if exists profiles_digest_parent_off_check;
alter table public.profiles add constraint profiles_digest_parent_off_check check (not (digest_opt_in and digest_parent_off));

-- Sign-up records the box (metadata digest_opt_in / digest_country, see the form). Replaces migration 26's
-- version of the function: the ONLY change is the digest lines marked "migration 30".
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
  v_digest boolean;
  v_country text;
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

  -- Weekly best-posts email (migration 30): the sign-up box. Only an explicit "true" from the form is a yes;
  -- anything else (missing, wrong type, server-created accounts) is no. The country is its own pick for this
  -- email (two letters from the form's list; never the IP address) and is kept only when the box is ticked.
  v_digest := coalesce((new.raw_user_meta_data ->> 'digest_opt_in') = 'true', false) and not v_server;
  v_country := upper(coalesce(new.raw_user_meta_data ->> 'digest_country', ''));
  if v_country !~ '^[A-Z]{2}$' then v_country := null; end if;

  insert into public.profiles (id, name, age_attested_min, age_attested_at, digest_opt_in, digest_opt_in_at, digest_country)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
          v_age, case when v_age is not null then now() end,
          v_digest, case when v_digest then now() end, case when v_digest then v_country end);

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

-- The member's choice, written by the hub's server only (so a parent's "off" is always honoured).
-- Raises 42501 'digest_parent_off' when a parent or guardian switched it off and the member tries to switch it on.
create or replace function public.set_digest_prefs(p_user uuid, p_opt_in boolean, p_country text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_country text := upper(coalesce(p_country, ''));
begin
  if v_country !~ '^[A-Z]{2}$' then v_country := null; end if;
  if p_opt_in and exists (select 1 from public.profiles where id = p_user and digest_parent_off) then
    raise exception 'digest_parent_off' using errcode = '42501';
  end if;
  update public.profiles
     set digest_opt_in = p_opt_in,
         digest_opt_in_at = case when p_opt_in and not digest_opt_in then now() when p_opt_in then digest_opt_in_at else null end,
         digest_country = case when p_opt_in then v_country end
   where id = p_user and account_status = 'active';
end;
$$;

-- Switch the weekly email off from a signed link: the member's own unsubscribe (p_parent = false) or a
-- parent or guardian's (p_parent = true, which also stops the member switching it back on). Returns whether the account exists.
create or replace function public.digest_turn_off(p_user uuid, p_parent boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.profiles
     set digest_opt_in = false, digest_opt_in_at = null, digest_country = null,
         digest_parent_off = digest_parent_off or p_parent,
         digest_parent_off_at = case when p_parent and not digest_parent_off then now() else digest_parent_off_at end
   where id = p_user;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- Members due an email now: opted in, not switched off by a parent, active, confirmed email, and not emailed in
-- the last p_min_days days. The country is returned to the hub's server for matching; it is never sent anywhere else.
drop function if exists public.digest_due_members(integer, uuid[], integer);
create or replace function public.digest_due_members(p_limit integer, p_exclude uuid[] default '{}', p_min_days integer default 6)
returns table (user_id uuid, email text, language text, country text, opt_in boolean, parent_off boolean)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, u.email::text, p.language, p.digest_country, p.digest_opt_in, p.digest_parent_off
    from public.profiles p
    join auth.users u on u.id = p.id
   where p.digest_opt_in and not p.digest_parent_off and p.account_status = 'active'
     and u.email is not null and u.email_confirmed_at is not null
     and (p.digest_last_sent_at is null or p.digest_last_sent_at < now() - make_interval(days => greatest(p_min_days, 1)))
     and not (p.id = any (coalesce(p_exclude, '{}')))
   order by p.id
   limit greatest(least(p_limit, 1000), 0);
$$;

-- Record that a member was handled this week (emailed, or nothing to send).
create or replace function public.digest_mark_sent(p_user uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set digest_last_sent_at = now() where id = p_user;
$$;

revoke execute on function public.set_digest_prefs(uuid, boolean, text) from public, anon, authenticated;
revoke execute on function public.digest_turn_off(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.digest_due_members(integer, uuid[], integer) from public, anon, authenticated;
revoke execute on function public.digest_mark_sent(uuid) from public, anon, authenticated;
grant execute on function public.set_digest_prefs(uuid, boolean, text) to service_role;
grant execute on function public.digest_turn_off(uuid, boolean) to service_role;
grant execute on function public.digest_due_members(integer, uuid[], integer) to service_role;
grant execute on function public.digest_mark_sent(uuid) to service_role;

-- Column privacy: nothing to add. Since migration 02 members and visitors can read only the listed
-- public profile columns and update only the listed ones, so the new columns are private and can be
-- changed only through the functions above (service role). The owner still sees their own through my_profile().
