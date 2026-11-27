-- Policy item 1 (Leo's rules, 27 Nov 2026): "I agree" consent records.
--  * New table consent_records: one row per agreement to the Terms AND the Copyright
--    and Takedown Policy (one box; the Privacy Policy is shown, not agreed to), with
--    account id, both versions, UTC time, method ('signup' / 'reconsent_after_change'),
--    screen language. No IP address. Members read only their own rows; nobody can
--    change or delete them except the retention purge.
--  * terms_versions.material: members are asked again only after a MATERIAL change.
--  * Sign-up (handle_new_user) writes consent_records instead of terms_acceptances.
--  * pending_terms() now lists only the Terms and Copyright Policy, and only when a
--    material change (or no agreement on record) needs a new tick. Same name and
--    result shape, so the old and the new code both work with it.
--  * record_consent() (server only): the re-agree write path (POST /api/consent).
--  * Records outlive the 30-day account erase (no foreign key; the closing date is
--    stamped when the account is erased) and are purged
--    consent_retention_after_close_days later (hub_settings, default 1095 = 3 years)
--    by purge_closed_consent_records() (server only, from /api/cron/purge-trash).
--  * Members who agreed to both documents under the old table keep that evidence
--    (copied once, method 'imported_legacy').
-- Can run before or after the code deploy. Does not need 02, 05 or 07. Must run AFTER
-- 03 and 08 (require_server and the private default privileges). Safe to run more
-- than once. Mirrors supabase/schema.sql (terms section, handle_new_user,
-- pending_terms, hub_settings).
-- Do NOT publish a material Terms/Copyright version until the new code is live: the
-- old /policies-update page writes only the old table.

-- Same default privileges as migrations 03 and 08: new functions are server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ---- Consent records (policy item 1; Leo's rules of 27 Nov 2026) -----------
-- One "I agree" box covers the Terms and Conditions AND the Copyright and
-- Takedown Policy. The Privacy Policy is shown as a notice, not agreed to.
-- One row per agreement, with only what the policies name: account id, both
-- version numbers, the time (timestamptz = an exact UTC instant), how
-- ('signup' or 'reconsent_after_change') and the screen language. No IP address.
-- 'imported_legacy' marks rows copied once from the old per-document table
-- terms_acceptances (which is no longer written).
-- No foreign key to the account, on purpose: the rows must outlive the 30-day
-- erase of a closed account. When the account is erased, account_closed_at is
-- set to the day it was closed; purge_closed_consent_records() removes the rows
-- consent_retention_after_close_days (hub_settings, default 1095 = 3 years) later.
-- Members read only their own rows. Nobody writes them from the browser: sign-up
-- goes through handle_new_user(), re-agreeing through the server (record_consent).
-- A new document version asks members again ONLY when it is material:
--   insert into public.terms_versions (kind, version, scope, summary, material)
--   values ('terms', '1.1', 'hub', 'Typo fixes', false);   -- no new tick
alter table public.terms_versions add column if not exists material boolean not null default true;

create table if not exists public.consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  terms_version text not null check (length(terms_version) between 1 and 64),
  copyright_version text not null check (length(copyright_version) between 1 and 64),
  accepted_at timestamptz not null default now(),
  method text not null check (method in ('signup', 'reconsent_after_change', 'imported_legacy')),
  ui_language text check (ui_language is null or (length(ui_language) <= 35 and ui_language ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$')),
  account_closed_at timestamptz
);
create index if not exists consent_records_user_idx on public.consent_records (user_id, accepted_at desc);
create index if not exists consent_records_closed_idx on public.consent_records (account_closed_at) where account_closed_at is not null;

-- Evidence is never edited: the only change allowed is setting the closing date
-- once, and rows are deleted only by purge_closed_consent_records().
create or replace function private.consent_records_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.consent_purge_ok', true) = 'on' then return old; end if;
    raise exception 'Consent records are kept as evidence and cannot be deleted.' using errcode = '42501';
  end if;
  if (new.id, new.user_id, new.terms_version, new.copyright_version, new.accepted_at, new.method, new.ui_language)
       is distinct from (old.id, old.user_id, old.terms_version, old.copyright_version, old.accepted_at, old.method, old.ui_language)
     or (old.account_closed_at is not null and new.account_closed_at is distinct from old.account_closed_at) then
    raise exception 'Consent records cannot be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists consent_records_no_change on public.consent_records;
create trigger consent_records_no_change before update or delete on public.consent_records
  for each row execute function private.consent_records_guard();

-- When an account is erased (the 30-day purge, or by hand), its consent rows
-- stay and start their retention clock from the day the account was closed.
create or replace function private.stamp_consent_on_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.consent_records
     set account_closed_at = case when old.account_status = 'deleted' and old.account_status_changed_at is not null
                                  then old.account_status_changed_at else now() end
   where user_id = old.id and account_closed_at is null;
  return old;
end;
$$;
drop trigger if exists profiles_stamp_consent_on_erase on public.profiles;
create trigger profiles_stamp_consent_on_erase after delete on public.profiles
  for each row execute function private.stamp_consent_on_account_erase();

alter table public.consent_records enable row level security;
revoke all on public.consent_records from public, anon, authenticated, service_role;
grant select on public.consent_records to authenticated, service_role;
drop policy if exists "members read their own consent records" on public.consent_records;
create policy "members read their own consent records" on public.consent_records
  for select to authenticated using (auth.uid() = user_id);

-- The current version of a hub document ('terms' or 'copyright').
create or replace function private.current_policy_version(p_kind text)
returns text
language sql
stable
set search_path = public
as $$
  select tv.version from public.terms_versions tv
   where tv.kind = p_kind and tv.scope = 'hub' and tv.published_at <= now()
   order by tv.published_at desc, tv.version desc
   limit 1;
$$;

-- True when the member has no agreement yet, or a MATERIAL version of the Terms
-- or the Copyright Policy was published after the newest version of it they agreed to.
create or replace function private.needs_reconsent(p_user uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  with agreed as (
    select (select max(x.published_at) from public.consent_records r
              join public.terms_versions x on x.kind = 'terms' and x.scope = 'hub' and x.version = r.terms_version
             where r.user_id = p_user) as terms_at,
           (select max(x.published_at) from public.consent_records r
              join public.terms_versions x on x.kind = 'copyright' and x.scope = 'hub' and x.version = r.copyright_version
             where r.user_id = p_user) as copyright_at
  )
  select p_user is not null and exists (
    select 1 from public.terms_versions tv, agreed a
     where tv.scope = 'hub' and tv.material and tv.published_at <= now()
       and ((tv.kind = 'terms' and tv.published_at > coalesce(a.terms_at, '-infinity'))
         or (tv.kind = 'copyright' and tv.published_at > coalesce(a.copyright_at, '-infinity')))
  );
$$;
revoke execute on function private.consent_records_guard() from public, anon, authenticated;
revoke execute on function private.stamp_consent_on_account_erase() from public, anon, authenticated;
revoke execute on function private.current_policy_version(text) from public, anon, authenticated;
revoke execute on function private.needs_reconsent(uuid) from public, anon, authenticated;

-- One-time copy of the old per-document acceptances: members who agreed to both
-- the Terms and the Copyright Policy keep that evidence (newest version of each).
-- Runs again harmlessly (members who already have a record are skipped).
insert into public.consent_records (user_id, terms_version, copyright_version, accepted_at, method)
select t.user_id, t.version, c.version, greatest(t.accepted_at, c.accepted_at), 'imported_legacy'
  from (select distinct on (a.user_id) a.user_id, a.version, a.accepted_at
          from public.terms_acceptances a where a.kind = 'terms' order by a.user_id, a.accepted_at desc) t
  join (select distinct on (a.user_id) a.user_id, a.version, a.accepted_at
          from public.terms_acceptances a where a.kind = 'copyright' order by a.user_id, a.accepted_at desc) c
    on c.user_id = t.user_id
 where not exists (select 1 from public.consent_records r where r.user_id = t.user_id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_age integer;
  v_lang text;
begin
  -- The sign-up form records an age attestation and terms acceptance as
  -- metadata. Anything under 13 is ignored (nobody can attest to that).
  v_age := case when (new.raw_user_meta_data ->> 'age_attested_min') ~ '^[0-9]{1,3}$'
                then (new.raw_user_meta_data ->> 'age_attested_min')::integer end;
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

-- Which documents the signed-in member must agree to again, for one scope. Only
-- the Terms and the Copyright Policy, and only after a MATERIAL change (or when
-- they have no agreement on record). Powers the "We updated our Terms" screen;
-- the Privacy Policy is never listed (it is shown, not agreed to).
create or replace function public.pending_terms(p_scope text default 'hub')
returns table (kind text, version text)
language sql
security definer
stable
set search_path = public
as $$
  select v.kind, v.version
    from (values (1, 'terms', private.current_policy_version('terms')),
                 (2, 'copyright', private.current_policy_version('copyright'))) as v(ord, kind, version)
   where p_scope = 'hub'
     and v.version is not null
     and private.needs_reconsent(auth.uid())
   order by v.ord;
$$;
-- Superseded by record_consent (server only). Kept for the old code until the
-- deploy; it only writes the old table, which nothing reads any more.
-- accept_terms(text, text): unchanged.

-- Server only (POST /api/consent): records one agreement to the CURRENT Terms and
-- Copyright Policy for an open account. Agreeing again to versions already on
-- record is a no-op that returns the existing record.
-- The method is 'signup' or 'reconsent_after_change'.
create or replace function public.record_consent(
  p_user uuid, p_terms_version text, p_copyright_version text, p_method text, p_ui_language text
)
returns uuid
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_id uuid;
  v_lang text := p_ui_language;
begin
  perform private.require_server();
  if p_method is null or p_method not in ('signup', 'reconsent_after_change') then
    raise exception 'Unknown consent method.' using errcode = '22023';
  end if;
  if p_user is null or not exists (select 1 from public.profiles where id = p_user and account_status <> 'deleted') then
    raise exception 'No open account.' using errcode = '42501';
  end if;
  if p_terms_version is distinct from private.current_policy_version('terms')
     or p_copyright_version is distinct from private.current_policy_version('copyright') then
    raise exception 'These are not the current versions. Please reload the page.' using errcode = '22023';
  end if;
  if v_lang is not null and (length(v_lang) > 35 or v_lang !~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$') then v_lang := null; end if;
  -- One at a time per member, so a double click cannot add two rows.
  perform pg_advisory_xact_lock(hashtextextended('consent:' || p_user::text, 0));
  select r.id into v_id from public.consent_records r
   where r.user_id = p_user and r.terms_version = p_terms_version and r.copyright_version = p_copyright_version
   order by r.accepted_at, r.id
   limit 1;
  if v_id is not null then return v_id; end if;
  insert into public.consent_records (user_id, terms_version, copyright_version, method, ui_language)
  values (p_user, p_terms_version, p_copyright_version, p_method, v_lang)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.record_consent(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_consent(uuid, text, text, text, text) to service_role;

-- Server only (daily, from /api/cron/purge-trash): erases consent records
-- consent_retention_after_close_days (hub_settings; default 1095 = 3 years,
-- never under 365) after the account closed. Also starts the clock for records
-- of an account that was removed some other way (for example by hand).
create or replace function public.purge_closed_consent_records()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_days integer;
  v_stamped integer;
  v_purged integer;
begin
  perform private.require_server();
  v_days := coalesce((select least(greatest(trunc((value)::numeric), 365), 36500)::integer
                        from public.hub_settings
                       where key = 'consent_retention_after_close_days' and jsonb_typeof(value) = 'number'), 1095);
  update public.consent_records r set account_closed_at = now()
   where r.account_closed_at is null and not exists (select 1 from public.profiles p where p.id = r.user_id);
  get diagnostics v_stamped = row_count;
  perform set_config('app.consent_purge_ok', 'on', true);
  delete from public.consent_records
   where account_closed_at is not null and account_closed_at < now() - make_interval(days => v_days);
  get diagnostics v_purged = row_count;
  perform set_config('app.consent_purge_ok', 'off', true);
  if v_stamped + v_purged > 0 then
    perform private.log_activity(null, 'consent-purge', null, null, null, null,
      jsonb_build_object('closed_stamped', v_stamped, 'purged', v_purged, 'days', v_days));
  end if;
  return jsonb_build_object('consent_closed_stamped', v_stamped, 'consent_purged', v_purged, 'consent_days', v_days);
end;
$$;
revoke execute on function public.purge_closed_consent_records() from public, anon, authenticated;
grant execute on function public.purge_closed_consent_records() to service_role;

-- How long consent records are kept after an account closes (policy item 1;
-- Privacy Policy section 13). Days; never less than 365 whatever is set.
insert into public.hub_settings (key, value) values
  ('consent_retention_after_close_days', '1095'::jsonb)
on conflict (key) do nothing;

-- Checks (expect t, f, f, t, f):
--   select has_table_privilege('authenticated', 'public.consent_records', 'select'),
--          has_table_privilege('authenticated', 'public.consent_records', 'insert'),
--          has_table_privilege('anon', 'public.consent_records', 'select'),
--          has_function_privilege('service_role', 'public.record_consent(uuid, text, text, text, text)', 'execute'),
--          has_function_privilege('authenticated', 'public.record_consent(uuid, text, text, text, text)', 'execute');
