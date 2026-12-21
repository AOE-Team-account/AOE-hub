-- Migration 71: let the hub server's own "AOEhub" system account be created, without depending on
-- what Supabase saves at insert time (Dec 21, 2026).
-- Why: Migration 70 also accepted the system email when email_confirmed_at was set at insert. But Supabase
-- saves BOTH app_metadata AND email_confirmed_at in follow-up UPDATEs after INSERT INTO auth.users, so the
-- live catch-up on Dec 21, 2026 still failed ("Database error creating new user").
-- Fix: a one-time "ticket". Right before it creates the AOEhub account, the server (service role only)
-- calls public.authorize_system_user_email(email). That stores the email in private.pending_system_users
-- for 2 minutes. handle_new_user then treats the new account as server-made when it finds (and removes)
-- a matching, unexpired ticket. The ticket works once only.
-- The Migration 70 email_confirmed_at shortcut is removed. The app_metadata server mark still works.
-- Every normal/public sign-up keeps exactly the same 13+ age and terms checks.
-- Safe to run more than once.

create table if not exists private.pending_system_users (
  email text primary key,
  expires_at timestamptz not null
);
alter table private.pending_system_users enable row level security;
revoke all on table private.pending_system_users from public, anon, authenticated;

create or replace function public.authorize_system_user_email(p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_email is null or lower(p_email) !~ '^aoehub-system-[a-z0-9]{8}@noreply\.aoe\.name$' then
    raise exception 'Not a system account email.' using errcode = '22023';
  end if;
  delete from private.pending_system_users where expires_at <= now();
  insert into private.pending_system_users (email, expires_at)
  values (lower(p_email), now() + interval '2 minutes')
  on conflict (email) do update set expires_at = excluded.expires_at;
end;
$$;
revoke all on function public.authorize_system_user_email(text) from public, anon, authenticated;
grant execute on function public.authorize_system_user_email(text) to service_role;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_age integer;
  v_min integer := private.int_setting('minimum_signup_age', 13, 13, 120);
  v_lang text;
  v_digest boolean;
  -- Migration 71: server-made account = the server mark, OR a one-time ticket the server left just before.
  v_server boolean := coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') = 'true';
  v_is_allowlisted boolean := false;
  v_m integer;
  v_y integer;
  v_now integer := extract(year from now() at time zone 'utc')::integer * 12 + extract(month from now() at time zone 'utc')::integer;
begin
  -- Use up a valid ticket for this email, if the server left one (works once only).
  delete from private.pending_system_users
   where email = lower(coalesce(new.email, ''))
     and expires_at > now();
  v_is_allowlisted := found;
  v_server := v_server or v_is_allowlisted;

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

  -- Weekly best-posts email (migration 30). Owner decision (11 Dec 2026, 3:23 PM): UNTICKED opt-in, so every new
  -- account starts OFF, whatever the sign-up metadata says. The member opts in after the country picker on first
  -- sign-in (onboarding) or in Settings. Countries are chosen there too (never the IP address).
  v_digest := false;

  -- Birth month and year were only needed for the check above. Drop them so they
  -- are not kept in sign-up metadata, the access token, or later account updates.
  -- Safe here: this trigger is AFTER INSERT, so the update does not run it again.
  -- DG-7: the weekly email answers are removed from sign-up metadata too, once they are saved below.
  if new.raw_user_meta_data ? 'birth_month' or new.raw_user_meta_data ? 'birth_year'
     or new.raw_user_meta_data ? 'digest_opt_in' then
    update auth.users
       set raw_user_meta_data = raw_user_meta_data - 'birth_month' - 'birth_year' - 'digest_opt_in'
     where id = new.id;
    new.raw_user_meta_data := new.raw_user_meta_data - 'birth_month' - 'birth_year' - 'digest_opt_in';
  end if;

  insert into public.profiles (id, name, age_attested_min, age_attested_at, digest_opt_in, digest_opt_in_at, digest_notice_seen_at)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
          v_age, case when v_age is not null then now() end,
          v_digest, case when v_digest then now() end, case when not v_server then now() end);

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
