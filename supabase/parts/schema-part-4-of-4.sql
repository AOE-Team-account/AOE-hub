-- AOEhub database setup, part 4 of 4. Run the parts in order (1, 2, 3 ...). Each part is safe to run again.

-- ============================================================================
-- Migration 41: Weekly email remembers which pinned items were sent
-- ============================================================================

-- Weekly best-posts email: remember which pinned items each member has already been emailed (Carita via Robin, 14 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of this branch (src/lib/digest/run.ts).
-- Safe to run more than once. Needs migration 30 (the weekly email) first. Append to supabase/schema.sql when the branch is merged.
--  * digest_items_sent: one row per member and pinned item that was put in an email. Nobody can read or write it
--    through the site (row rules on, no rules added, rights removed); only the hub's server (service role) uses it.
--  * digest_sent_items(member): the items that member already got.   digest_mark_items_sent(member, boards, ids): record new ones.
--  * Nothing here changes who is emailed: the weekly email stays an UNTICKED opt-in and the policy version is not touched.

create table if not exists public.digest_items_sent (
  user_id uuid not null references public.profiles (id) on delete cascade,
  board text not null check (board in ('file', 'post')),
  item_id uuid not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, board, item_id)
);
alter table public.digest_items_sent enable row level security;
revoke all on table public.digest_items_sent from public, anon, authenticated;
grant select, insert, delete on table public.digest_items_sent to service_role;

create or replace function public.digest_sent_items(p_user uuid)
returns table (board text, item_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select s.board, s.item_id from public.digest_items_sent s where s.user_id = p_user;
$$;

create or replace function public.digest_mark_items_sent(p_user uuid, p_boards text[], p_ids uuid[])
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.digest_items_sent (user_id, board, item_id)
  select p_user, b, i
    from unnest(coalesce(p_boards, '{}'), coalesce(p_ids, '{}')) as x(b, i)
   where b in ('file', 'post')
  on conflict do nothing;
$$;

revoke execute on function public.digest_sent_items(uuid) from public, anon, authenticated;
revoke execute on function public.digest_mark_items_sent(uuid, text[], uuid[]) from public, anon, authenticated;
grant execute on function public.digest_sent_items(uuid) to service_role;
grant execute on function public.digest_mark_items_sent(uuid, text[], uuid[]) to service_role;


-- ============================================================================
-- Migration 39: People search refreshes the Creator idle timer
-- ============================================================================

-- Creator panel: searching for people counts as using the panel (Dec 14 2026).
--
-- find_people (the People search) checked the unlocked Creator panel with creator_unlocked(false), which does not
-- refresh the 30-minute idle timer, so a Creator who only searched for people could be locked out in the middle
-- of work. It now uses creator_unlocked(true), like every Creator action (role changes, restores, the case
-- queues and so on already do): each search by the unlocked Creator restarts the 30 minutes.
-- Nothing else changes: the idle limit stays 30 minutes in private.creator_unlocked, a locked panel is still
-- refused with the same message, and the passive reads that a page load makes (get_hub_settings, list_appeals,
-- warning_summaries ...) still do NOT refresh the timer. The function is no longer marked STABLE because it now
-- writes the last-used time (inside creator_unlocked). The body is the live one (read Dec 14 2026) with only
-- those two changes. The app shows the clear "locked after 30 minutes" message with an Unlock button by
-- asking creator_status, so no other database function needs a new error code.
-- Safe to run twice.

create or replace function public.find_people(p_query text)
 RETURNS TABLE(id uuid, name text, display_name text, email text, account_status text, roles text[], record text, has_two_step boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_q text := btrim(coalesce(p_query, ''));
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if char_length(v_q) < 2 then return; end if;
  return query
    select p.id, p.name, p.display_name, u.email::text, p.account_status,
           coalesce((select array_agg(r.role order by r.role) from public.user_roles r where r.user_id = p.id), '{}'::text[]),
           private.record_text(p.id),
           exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified')
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.name ilike '%' || v_q || '%' or p.display_name ilike '%' || v_q || '%' or u.email ilike '%' || v_q || '%'
     order by p.name
     limit 20;
end;
$function$;


-- ============================================================================
-- Migration 42: custom AI service, first-time-questions marker, edit check, key-help translations
-- ============================================================================

-- Migration 20261217_42: custom AI service, first-time-questions marker, edit permission check, key-help translations.
-- (Dec 17, 2026 fixes, items 6, 7 and 14.)

-- 1) "First-time questions done" marker. The "mainland China or not" question is gone, so profiles.region no
--    longer tells whether someone finished /onboarding. Older accounts that answered it count as done.
alter table public.profiles add column if not exists onboarded_at timestamptz;
update public.profiles set onboarded_at = coalesce(member_since, now()) where onboarded_at is null and region is not null;
grant update (onboarded_at) on public.profiles to authenticated;

-- 2) Can the signed-in member post or edit right now? (Same rule as posting: active, not restricted, not Creator.)
--    Used by /api/my-content/edit before it saves an edited post or file description.
create or replace function public.my_can_participate()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select private.can_participate(auth.uid());
$$;
revoke execute on function public.my_can_participate() from public, anon;
grant execute on function public.my_can_participate() to authenticated, service_role;

-- 3) "Add your own" AI service: a name and an https address (OpenAI-style API). The address is checked again
--    on the server (public internet only) when it is saved and every time it is used.
alter table public.user_ai_settings add column if not exists custom_name text;
alter table public.user_ai_settings add column if not exists base_url text;
alter table public.user_ai_settings drop constraint if exists user_ai_settings_provider_check;
alter table public.user_ai_settings add constraint user_ai_settings_provider_check
  check (provider in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow', 'custom'));
alter table public.user_ai_settings drop constraint if exists user_ai_settings_custom_check;
alter table public.user_ai_settings add constraint user_ai_settings_custom_check
  check (
    (provider <> 'custom' and custom_name is null and base_url is null)
    or (provider = 'custom'
        and custom_name is not null and char_length(custom_name) between 1 and 60
        and base_url is not null and char_length(base_url) <= 300 and base_url ~ '^https://[^\s/?#@]+(/[^\s?#]*)?$')
  );

drop function if exists public.set_my_ai_key(text, text, text);
create or replace function public.set_my_ai_key(p_provider text, p_model text, p_key text,
                                                p_custom_name text default null, p_base_url text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing uuid;
  v_secret uuid;
  v_name text := nullif(btrim(coalesce(p_custom_name, '')), '');
  v_url text := nullif(btrim(coalesce(p_base_url, '')), '');
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if p_provider not in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow', 'custom') then raise exception 'Unsupported provider.'; end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/-]{1,100}$' then raise exception 'Invalid model name.'; end if;
  if p_key is null or char_length(p_key) not between 8 and 512 then raise exception 'Invalid key.'; end if;
  if p_provider = 'custom' then
    if v_name is null or char_length(v_name) > 60 then raise exception 'Invalid service name.'; end if;
    if v_url is null or char_length(v_url) > 300 or v_url !~ '^https://[^\s/?#@]+(/[^\s?#]*)?$' then raise exception 'Invalid service address.'; end if;
  else
    v_name := null;
    v_url := null;
  end if;

  select vault_secret_id into v_existing from public.user_ai_settings where user_id = v_uid;
  if v_existing is not null then
    perform vault.update_secret(v_existing, p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
    v_secret := v_existing;
  else
    v_secret := vault.create_secret(p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
  end if;

  insert into public.user_ai_settings (user_id, provider, model, vault_secret_id, custom_name, base_url)
  values (v_uid, p_provider, p_model, v_secret, v_name, v_url)
  on conflict (user_id) do update
    set provider = excluded.provider, model = excluded.model,
        vault_secret_id = excluded.vault_secret_id, custom_name = excluded.custom_name,
        base_url = excluded.base_url, updated_at = now();
end;
$$;
revoke execute on function public.set_my_ai_key(text, text, text, text, text) from public, anon;
grant execute on function public.set_my_ai_key(text, text, text, text, text) to authenticated;

drop function if exists public.get_user_ai_key(uuid);
create or replace function public.get_user_ai_key(p_user_id uuid)
returns table (provider text, model text, api_key text, custom_name text, base_url text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  select s.provider, s.model, v.decrypted_secret, s.custom_name, s.base_url
  from public.user_ai_settings s
  join vault.decrypted_secrets v on v.id = s.vault_secret_id
  where s.user_id = p_user_id;
end;
$$;
revoke execute on function public.get_user_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.get_user_ai_key(uuid) to service_role;

-- 4) The "how to get a key" help rows are translated like posts.
alter table public.content_translations drop constraint if exists content_translations_item_type_check;
alter table public.content_translations add constraint content_translations_item_type_check
  check (item_type in ('experience-post', 'file', 'comment', 'notice', 'notification', 'appeal', 'policy', 'key-help'));


-- ============================================================================
-- Migration 43: unpinning says why it did not work
-- ============================================================================

-- Migration 20261217_43: unpinning says why it did not work (Dec 17, 2026, item 15).
-- Before: when the Creator tried to unpin someone else's pin while the Creator panel had locked (30 minutes
-- without use), unpin_my_item quietly deleted nothing, so the pin looked impossible to remove.
-- Now: the person who pinned it can always unpin it; the Creator can unpin anyone's pin when the panel is
-- unlocked and gets "Unlock the Creator panel first." when it is not; anyone else gets a clear refusal.
-- Unpinning everything on a board (no item id) is unchanged.
create or replace function public.unpin_my_item(p_board text, p_item_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if p_item_id is null then
    delete from public.verified_pins where user_id = v_uid and board = p_board;
    return;
  end if;
  if not exists (select 1 from public.verified_pins where board = p_board and item_id = p_item_id) then
    return;  -- already unpinned: nothing to do
  end if;
  if exists (select 1 from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id) then
    delete from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id;
  elsif private.has_role(v_uid, 'creator') then
    if not private.creator_unlocked(true) then
      raise exception 'Unlock the Creator panel first.';
    end if;
    delete from public.verified_pins where board = p_board and item_id = p_item_id;
  else
    raise exception 'Only the person who pinned it or the Creator can unpin it.';
  end if;
end;
$$;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;


-- ============================================================================
-- Migration 44: Watcher and Deacon invitations
-- ============================================================================

-- Migration 20261217_44: Watcher and Deacon invitations (Dec 17, 2026, item 9).
-- Before: when two-step sign-in is required for staff and the person had not turned it on, the Creator's
-- Watcher/Deacon box was greyed out and "Ask them" only sent an English reminder to the bell. Nothing told
-- the person they had been chosen, and turning on two-step sign-in afterwards gave them nothing: the
-- Creator had to come back and try again. So "the Creator can't add a Watcher and the Watcher can't see
-- the invite".
-- Now: grant_role keeps an invitation (role_invites) and sends a 'role-invite' message instead of refusing.
-- As soon as the person has two-step sign-in on, accept_role_invites() (called by the site after they turn
-- it on, and at every sign-in) gives them the role. Invitations last 30 days and the Creator can cancel one.
create table if not exists public.role_invites (
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('watcher', 'deacon')),
  invited_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, role)
);
alter table public.role_invites enable row level security;
drop policy if exists "members read their own role invites" on public.role_invites;
create policy "members read their own role invites" on public.role_invites
  for select using (auth.uid() = user_id);
revoke all on public.role_invites from anon, authenticated;
grant select on public.role_invites to authenticated;

create or replace function private.role_granted_body(p_role text, p_label text)
returns text
language sql
immutable
as $$
  select case p_role
    when 'watcher'  then 'You have been chosen by the Creator to become a Watcher. You can now see every post, comment and file, review reports, add notices, warn and delete.'
    when 'deacon'   then 'You have been chosen by the Creator to become a Deacon. You can now see every post and comment, review their reports, add notices, warn and delete.'
    when 'answerer' then 'The Creator has made you an Answerer. Your posts, files and comments are pinned to the top and an A badge appears next to your name.'
    when 'verified' then 'The Creator has verified you. A V badge appears next to your name and your comments are highlighted.'
    else format('The Creator has given you the %s role.', p_label)
  end;
$$;
revoke execute on function private.role_granted_body(text, text) from public, anon, authenticated;

create or replace function public.grant_role(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_def public.role_definitions;
  v_n integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can give roles.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be given here.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'That person does not exist.'; end if;
  if p_role in ('watcher', 'deacon') and private.setting_true('require_2fa_staff')
     and not exists (select 1 from auth.mfa_factors where user_id = p_user_id and status = 'verified') then
    -- Two-step sign-in is not on yet: keep an invitation instead of refusing.
    if exists (select 1 from public.user_roles where user_id = p_user_id and role = p_role) then return; end if;
    insert into public.role_invites (user_id, role, invited_by) values (p_user_id, p_role, v_uid)
    on conflict (user_id, role) do update set invited_by = excluded.invited_by, created_at = now();
    perform private.log_activity(v_uid, 'role-invited', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id,
            format('The Creator has invited you to become a %s. Turn on two-step sign-in (Settings → Two-step sign-in) and you get the role straight away.', v_def.label),
            'role-invite', jsonb_build_object('role', p_role));
    return;
  end if;

  insert into public.user_roles (user_id, role, granted_by) values (p_user_id, p_role, v_uid)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  delete from public.role_invites where user_id = p_user_id and role = p_role;
  if v_n = 0 then return; end if;

  perform private.log_activity(v_uid, 'role-granted', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, private.role_granted_body(p_role, v_def.label), 'role-granted', jsonb_build_object('role', p_role));
end;
$$;
revoke execute on function public.grant_role(uuid, text) from public, anon;
grant execute on function public.grant_role(uuid, text) to authenticated;

-- The signed-in member takes up their invitations once two-step sign-in is on. Returns the roles given.
create or replace function public.accept_role_invites()
returns setof text
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  r record;
  v_n integer;
  v_label text;
begin
  if v_uid is null then return; end if;
  delete from public.role_invites where user_id = v_uid and created_at < now() - interval '30 days';
  if not exists (select 1 from public.role_invites where user_id = v_uid) then return; end if;
  if not exists (select 1 from auth.mfa_factors where user_id = v_uid and status = 'verified') then return; end if;
  if not exists (select 1 from public.profiles where id = v_uid and account_status = 'active') or private.is_restricted(v_uid) then return; end if;
  for r in delete from public.role_invites where user_id = v_uid returning role, invited_by loop
    if r.invited_by is null or not private.has_role(r.invited_by, 'creator') then continue; end if;
    insert into public.user_roles (user_id, role, granted_by) values (v_uid, r.role, r.invited_by)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then continue; end if;
    select label into v_label from public.role_definitions where code = r.role;
    perform private.log_activity(r.invited_by, 'role-granted', 'user', v_uid, v_uid, null, jsonb_build_object('role', r.role, 'via', 'invite'));
    insert into public.notifications (user_id, body, kind, data)
    values (v_uid, private.role_granted_body(r.role, coalesce(v_label, r.role)), 'role-granted', jsonb_build_object('role', r.role));
    return next r.role;
  end loop;
end;
$$;
revoke execute on function public.accept_role_invites() from public, anon;
grant execute on function public.accept_role_invites() to authenticated;

-- Creator only: the invitations still waiting, and cancelling one.
create or replace function public.list_role_invites()
returns table (user_id uuid, role text, created_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Only the Creator can do this.'; end if;
  return query
    select i.user_id, i.role, i.created_at from public.role_invites i
     where i.created_at >= now() - interval '30 days'
     order by i.created_at desc;
end;
$$;
revoke execute on function public.list_role_invites() from public, anon;
grant execute on function public.list_role_invites() to authenticated;

create or replace function public.cancel_role_invite(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  delete from public.role_invites where user_id = p_user_id and role = p_role;
  if found then
    perform private.log_activity(auth.uid(), 'role-invite-cancelled', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  end if;
end;
$$;
revoke execute on function public.cancel_role_invite(uuid, text) from public, anon;
grant execute on function public.cancel_role_invite(uuid, text) to authenticated;


-- ============================================================================
-- Migration 45: the Answerers' daily email of new questions
-- ============================================================================

-- Migration 20261217_45: the Answerers' daily email of new questions (Dec 17, 2026, item 8).
-- Once a day (scheduled job /api/cron/answerer-digest), every Answerer gets ONE email listing the new posts in
-- the "Question" category since their last such email, and only on days when there is at least one. Their own
-- questions are left out. Each email has a signed "stop these emails" link (switch off only).
-- Everything here is for the server (service role) only.
alter table public.profiles add column if not exists answerer_digest_off boolean not null default false;
alter table public.profiles add column if not exists answerer_digest_last_at timestamptz;

-- Answerers who may get today's email: active, confirmed email, not switched off, nothing sent in 20 hours.
create or replace function public.answerer_digest_due(p_limit integer default 500)
returns table (user_id uuid, email text, language text, last_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, u.email::text, p.language, p.answerer_digest_last_at
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
    join auth.users u on u.id = p.id
   where r.role = 'answerer'
     and p.account_status = 'active' and not p.answerer_digest_off
     and u.email is not null and u.email_confirmed_at is not null
     and (p.answerer_digest_last_at is null or p.answerer_digest_last_at < now() - interval '20 hours')
   order by p.id
   limit greatest(least(p_limit, 2000), 0);
$$;

-- New questions (at most 7 days back) that everyone can see: not deleted, author active.
create or replace function public.answerer_digest_questions(p_since timestamptz)
returns table (id uuid, title text, body text, author_id uuid, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.title, e.body, e.author_id, e.created_at
    from public.experience_posts e
   where e.category = 'question' and e.board = 'experience' and e.deleted_at is null
     and e.created_at > greatest(coalesce(p_since, now() - interval '1 day'), now() - interval '7 days')
     and private.author_is_active(e.author_id)
   order by e.created_at desc
   limit 50;
$$;

-- Claim before sending, so two runs at the same time cannot both email the same Answerer.
-- Returns the previous time (or null) when claimed; nothing when someone else already claimed.
create or replace function public.answerer_digest_claim(p_user uuid)
returns table (claimed boolean, previous timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prev timestamptz;
begin
  select answerer_digest_last_at into v_prev from public.profiles where id = p_user for update;
  if not found or (v_prev is not null and v_prev >= now() - interval '20 hours') then
    return query select false, v_prev;
    return;
  end if;
  update public.profiles set answerer_digest_last_at = now() where id = p_user;
  return query select true, v_prev;
end;
$$;

-- A send that failed for a temporary reason gives the Answerer back (the previous time is restored).
create or replace function public.answerer_digest_release(p_user uuid, p_previous timestamptz)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set answerer_digest_last_at = p_previous where id = p_user;
$$;

-- The signed link in the email: switch these emails off (never on).
create or replace function public.answerer_digest_turn_off(p_user uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set answerer_digest_off = true where id = p_user;
$$;

revoke execute on function public.answerer_digest_due(integer) from public, anon, authenticated;
revoke execute on function public.answerer_digest_questions(timestamptz) from public, anon, authenticated;
revoke execute on function public.answerer_digest_claim(uuid) from public, anon, authenticated;
revoke execute on function public.answerer_digest_release(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.answerer_digest_turn_off(uuid) from public, anon, authenticated;
grant execute on function public.answerer_digest_due(integer) to service_role;
grant execute on function public.answerer_digest_questions(timestamptz) to service_role;
grant execute on function public.answerer_digest_claim(uuid) to service_role;
grant execute on function public.answerer_digest_release(uuid, timestamptz) to service_role;
grant execute on function public.answerer_digest_turn_off(uuid) to service_role;


-- ============================================================================
-- Migration 46: licence chosen for each uploaded file, with licence history
-- ============================================================================

-- Migration 20261217_46: licence chosen for each uploaded file (Dec 17, 2026).
-- Members choose one of four licences when they upload (default CC BY-NC 4.0). Existing files get CC BY-NC 4.0.
-- The owner may change the licence later; every licence a file has had stays in file_licence_history,
-- so a CC licence that was once given stays on record.
alter table public.file_posts add column if not exists licence text not null default 'cc-by-nc-4.0';
update public.file_posts set licence = 'cc-by-nc-4.0' where licence is null;
alter table public.file_posts drop constraint if exists file_posts_licence_check;
alter table public.file_posts add constraint file_posts_licence_check
  check (licence in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0'));

create table if not exists public.file_licence_history (
  id bigint generated always as identity primary key,
  file_post_id uuid not null references public.file_posts (id) on delete cascade,
  licence text not null check (licence in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0')),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists file_licence_history_post_idx on public.file_licence_history (file_post_id, changed_at);
alter table public.file_licence_history enable row level security;
-- The owner of the file (and reviewers) may read its history; nobody writes it except the trigger below.
drop policy if exists "owner reads own licence history" on public.file_licence_history;
create policy "owner reads own licence history" on public.file_licence_history
  for select using (
    exists (select 1 from public.file_posts p where p.id = file_post_id and p.author_id = auth.uid())
    or private.is_reviewer(auth.uid())
  );
revoke all on public.file_licence_history from anon, authenticated;
grant select on public.file_licence_history to authenticated;

create or replace function private.record_file_licence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.licence is distinct from old.licence then
    insert into public.file_licence_history (file_post_id, licence, changed_by)
    values (new.id, new.licence, coalesce(auth.uid(), new.author_id));
  end if;
  return new;
end;
$$;
revoke execute on function private.record_file_licence() from public, anon, authenticated;
drop trigger if exists file_posts_licence_history on public.file_posts;
create trigger file_posts_licence_history after insert or update of licence on public.file_posts
  for each row execute function private.record_file_licence();

-- Files that already exist: record their starting licence once.
insert into public.file_licence_history (file_post_id, licence, changed_by, changed_at)
select p.id, p.licence, p.author_id, p.created_at from public.file_posts p
 where not exists (select 1 from public.file_licence_history h where h.file_post_id = p.id);

-- The upload route (server only) passes the chosen licence when it creates the file post.
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean);
create or replace function public.create_file_post(
  p_author uuid, p_title text, p_description text, p_section text, p_media_type text,
  p_authorship text, p_remix_of uuid, p_made_with_ai boolean, p_licence text default 'cc-by-nc-4.0'
)
returns setof public.file_posts
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  if not private.can_participate(p_author) then
    raise exception 'This account cannot post right now.' using errcode = '42501';
  end if;
  if (select count(*) from public.file_posts where author_id = p_author and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can share up to 30 file posts a day. Please try again tomorrow.';
  end if;
  if p_licence is null or p_licence not in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0') then
    p_licence := 'cc-by-nc-4.0';
  end if;
  return query
  insert into public.file_posts (author_id, title, description, section, media_type, authorship, remix_of_post_id, made_with_ai, licence)
  values (p_author, p_title, p_description, p_section, p_media_type, p_authorship, p_remix_of, coalesce(p_made_with_ai, false), p_licence)
  returning *;
end;
$$;
revoke execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text) to service_role;


-- ============================================================================
-- Migration 47: private moderation standard and private checker log
-- ============================================================================

-- Migration 20261217_47: private moderation standard and private checker log (Dec 17, 2026).
-- The internal moderation standard is CONFIDENTIAL. Its text is NOT in this file and not anywhere in the
-- repository: it is loaded into private.moderation_standard by a separate SQL file kept outside git
-- (/home/box/projects/AOE-Hub/private/). If the table is empty, the checker uses its built-in safe fallback.
-- Both tables live in the private schema (not exposed by the API), have RLS on, no policies at all, and
-- are reachable only by the server (service role).
create table if not exists private.moderation_standard (
  id text primary key,
  version text not null,
  prompt text not null,
  updated_at timestamptz not null default now()
);
alter table private.moderation_standard enable row level security;
revoke all on private.moderation_standard from public, anon, authenticated;
grant select on private.moderation_standard to service_role;

-- Content decisions only: which item, what the checker decided, category, confidence, short internal reason
-- and the quoted evidence. No author identity and no inference about any person.
create table if not exists private.moderation_check_log (
  id bigint generated always as identity primary key,
  item_type text not null check (item_type in ('experience-post', 'comment', 'file')),
  item_id uuid not null,
  decision text not null check (decision in ('allow', 'flag', 'hide')),
  category text check (category is null or category in ('A', 'B', 'C', 'D', 'E', 'none')),
  confidence numeric(4, 3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  reason_internal text,
  evidence text,
  standard_version text,
  checked_at timestamptz not null default now()
);
create index if not exists moderation_check_log_item_idx on private.moderation_check_log (item_type, item_id);
alter table private.moderation_check_log enable row level security;
revoke all on private.moderation_check_log from public, anon, authenticated;
grant select, insert on private.moderation_check_log to service_role;

-- Server-only readers/writers (the API does not expose the private schema).
create or replace function public.moderation_standard_text()
returns table (version text, prompt text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query select s.version, s.prompt from private.moderation_standard s where s.id = 'current';
end;
$$;
revoke execute on function public.moderation_standard_text() from public, anon, authenticated;
grant execute on function public.moderation_standard_text() to service_role;

create or replace function public.moderation_log_decision(
  p_item_type text, p_item_id uuid, p_decision text, p_category text, p_confidence numeric,
  p_reason text, p_evidence text, p_version text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.require_server();
  insert into private.moderation_check_log (item_type, item_id, decision, category, confidence, reason_internal, evidence, standard_version)
  values (p_item_type, p_item_id, p_decision,
          case when p_category in ('A', 'B', 'C', 'D', 'E', 'none') then p_category end,
          case when p_confidence between 0 and 1 then round(p_confidence, 3) end,
          left(p_reason, 500), left(p_evidence, 500), left(p_version, 40));
end;
$$;
revoke execute on function public.moderation_log_decision(text, uuid, text, text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.moderation_log_decision(text, uuid, text, text, numeric, text, text, text) to service_role;

-- The checker now also checks new file posts (title and description).
alter table public.auto_checks drop constraint if exists auto_checks_item_type_check;
alter table public.auto_checks add constraint auto_checks_item_type_check
  check (item_type in ('experience-post', 'comment', 'file'));


-- ============================================================================
-- Migration 48: removal notices: neutral Terms wording with appeal route, spam-closed account notice, copyright notice copy for the author
-- ============================================================================

-- Migration 20261217_48: neutral removal notices and the appeal route (Dec 17, 2026).
-- A removed post, comment or file: the author is told it was removed under the AOEhub Terms of Use, how to
-- contact us, and how to appeal (reply or email within 6 months, Terms 8.3). The reason is no longer named.
-- An account closed by the Creator: the person gets a notice (they cannot sign in any more, so it is kept for
-- the record and for any later contact). Copyright removals keep the existing copyright flow.

create or replace function public.soft_delete_item(p_kind text, p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
  v_row jsonb;
  v_reason public.moderation_reasons;
  v_reports uuid[];
  v_report_type text;
  v_label text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'delete') then
    raise exception 'You are not allowed to delete this kind of item.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'delete' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  if p_kind = 'file' then
    select author_id, to_jsonb(t) into v_author, v_row from public.file_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'post' then
    select author_id, to_jsonb(t) into v_author, v_row from public.experience_posts t where id = p_id and deleted_at is null;
  else
    select author_id, to_jsonb(t) into v_author, v_row from public.comments t where id = p_id and deleted_at is null;
  end if;
  if v_row is null then raise exception 'That item does not exist or is already deleted.'; end if;

  -- No self-review: you may see reports about your own item but never act on it.
  if v_author = v_uid then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  if p_kind = 'file' then
    update public.file_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'file-post' and source_id = p_id;
  elsif p_kind = 'post' then
    update public.experience_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'experience-post' and source_id = p_id;
  else
    update public.comments set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
  end if;

  -- Reports about it are settled by this deletion; remember which, so undoing
  -- the deletion can reopen exactly those.
  perform private.clear_pins_for_item(p_kind, p_id);
  if p_kind = 'comment' then perform private.drop_kb_for_comment(p_id); end if;
  if p_kind = 'post' then perform private.drop_kb_answers_on_post(p_id); end if;
  v_report_type := case p_kind when 'file' then 'file' when 'post' then 'experience-post' else 'comment' end;
  select coalesce(array_agg(id), '{}') into v_reports
    from public.reports where target_type = v_report_type and target_id = p_id and status = 'open';
  update public.reports set status = 'resolved' where id = any (v_reports);

  perform private.log_activity(
    v_uid, 'delete', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row)
  );

  v_label := case p_kind when 'file' then 'file' when 'post' then 'post' else 'comment' end;
  insert into public.notifications (user_id, body, kind, data)
  values (
    v_author,
    'Your content was removed under the AOEhub Terms of Use. If you have questions, contact info@aoe.name. You may ask us to review this by replying to this message or emailing info@aoe.name within 6 months (Terms of Use, section 8.3).',
    'content-removed',
    jsonb_build_object('item_kind', p_kind, 'reason', p_reason)
  );
end;
$$;

-- Account closed by the Creator: neutral notice about repeated spam.
create or replace function public.set_account_status(p_user_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_old text;
  v_profile jsonb;
  v_prior bigint;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if p_status not in ('active', 'deleted') then raise exception 'Unknown status.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if p_status = 'deleted' and private.has_role(p_user_id, 'creator') then raise exception 'The Creator account cannot be deleted here.'; end if;

  select to_jsonb(p) into v_profile from public.profiles p where id = p_user_id;
  v_old := private.apply_account_status(v_uid, p_user_id, p_status, p_reason);
  if v_old = p_status then return; end if;

  if p_status = 'deleted' then
    perform private.log_activity(v_uid, 'delete-account', 'user', p_user_id, p_user_id, null,
                                 jsonb_build_object('from', v_old, 'by', 'creator', 'profile', v_profile));
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id,
            'Your account was closed under the AOEhub Terms of Use because of repeated spam. If you have questions, contact info@aoe.name. You may ask us to review this by replying to this message or emailing info@aoe.name within 6 months (Terms of Use, section 8.3).',
            'account-closed-spam', '{}'::jsonb);
  else
    -- Lifting a suspension or restoring a deleted account IS the undo of it.
    select l.id into v_prior from public.activity_log l
     where l.target_kind = 'user' and l.target_id = p_user_id and l.action in ('suspend', 'delete-account')
       and not exists (select 1 from public.activity_log u where u.undoes = l.id)
     order by l.id desc limit 1;
    if v_prior is not null then
      perform private.log_activity(v_uid, 'undo', 'user', p_user_id, p_user_id, null,
                                   jsonb_build_object('undid_action', (select action from public.activity_log where id = v_prior)), v_prior);
    else
      perform private.log_activity(v_uid, 'restore-account', 'user', p_user_id, p_user_id, null, jsonb_build_object('from', v_old));
    end if;
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id, case when v_old = 'suspended' then 'Your suspension was lifted. You can use your account again.'
                            else 'Your account was restored.' end,
            'account-restored', jsonb_build_object('from', v_old));
  end if;
end;
$$;

-- The author of an item hidden after a copyright notice can read a copy of that notice (the work named, the
-- address reported, and the claimant's name; never the claimant's email, address or phone).
create or replace function public.my_copyright_notice_copy(p_notice uuid)
returns table (claimant_name text, rights_holder text, original_work text, infringing_url text, received_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null then return; end if;
  return query
    select n.claimant_name, n.rights_holder, n.original_work, n.infringing_url, n.created_at
      from public.takedown_notices n
     where n.id = p_notice
       and exists (select 1 from public.notifications f
                    where f.user_id = auth.uid() and f.kind = 'copyright-removed' and f.data ->> 'notice_id' = p_notice::text);
end;
$$;
revoke execute on function public.my_copyright_notice_copy(uuid) from public, anon;
grant execute on function public.my_copyright_notice_copy(uuid) to authenticated;


-- ============================================================================
-- Migration 20261217_49: hide private columns and fix role_granted_body search_path (Dec 17, 2026).
-- ============================================================================

-- Migration 49 (Dec 17, 2026): hide a few private columns from visitors and members,
-- and give private.role_granted_body a fixed search_path.
--   * experience_posts.posted_by (which staff member posted as AOEhub),
--     deleted_by and deleted_reason
--   * moderation_reasons.note (internal notes)
--   * user_roles.granted_by (who granted a role)
-- A column revoke does nothing while the role has SELECT on the whole table, so
-- table SELECT is taken away and SELECT is given back on the other columns only.
-- The app reads posts with a named column list (never select("*")), and the
-- trash list comes from the security-definer function list_trash, so the app
-- keeps working. The server (service_role) is not changed.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

revoke select on public.experience_posts from anon, authenticated;
grant select (id, author_id, category, title, body, views, pinned, is_announcement, created_at,
              deleted_at, made_with_ai, board, buzz_kind, country, sources, is_ai, link_url, link_platform)
  on public.experience_posts to anon, authenticated;

revoke select on public.moderation_reasons from anon, authenticated;
grant select (code, label, level, applies_to, section, sort_order, active)
  on public.moderation_reasons to anon, authenticated;

revoke select on public.user_roles from anon, authenticated;
grant select (user_id, role, granted_at)
  on public.user_roles to anon, authenticated;

alter function private.role_granted_body(text, text) set search_path = public;

-- Check (expect f, f, f, f, f for the hidden columns and t for a public one):
-- select has_column_privilege('anon', 'public.experience_posts', 'posted_by', 'select'),
--        has_column_privilege('anon', 'public.experience_posts', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.experience_posts', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.moderation_reasons', 'note', 'select'),
--        has_column_privilege('anon', 'public.user_roles', 'granted_by', 'select'),
--        has_column_privilege('anon', 'public.experience_posts', 'body', 'select');


-- ============================================================================
-- Migration 20261217_50: hide comments and file_posts deleted_by/deleted_reason (Dec 17, 2026).
-- ============================================================================

-- Migration 50 (Dec 17, 2026): hide who deleted a comment or file, and why, from
-- visitors and members:
--   * comments.deleted_by, comments.deleted_reason
--   * file_posts.deleted_by, file_posts.deleted_reason
-- Same method as migration 49: a column revoke does nothing while the role has
-- SELECT on the whole table, so table SELECT is taken away and SELECT is given
-- back on the other columns only.
-- The app reads comments and file posts with a named column list (never
-- select("*")). The Creator's trash list comes from the security-definer
-- function list_trash, and uploads create file posts through the
-- security-definer function create_file_post on the server, so staff and
-- Creator views keep working. The server (service_role) is not changed.
-- DEPLOY THE NEW APP CODE BEFORE (OR WITH) THIS MIGRATION: the older code reads
-- these tables with select("*"), which is refused once this runs.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

revoke select on public.comments from anon, authenticated;
grant select (id, parent_type, parent_id, parent_comment_id, author_id, type, body, created_at, deleted_at)
  on public.comments to anon, authenticated;

revoke select on public.file_posts from anon, authenticated;
grant select (id, author_id, title, description, section, media_type, authorship, remix_of_post_id, views,
              changelog, created_at, updated_at, made_with_ai, deleted_at, licence)
  on public.file_posts to anon, authenticated;

-- Check (expect f for the four hidden columns and t for a public one):
-- select has_column_privilege('anon', 'public.comments', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.comments', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.file_posts', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.file_posts', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.file_posts', 'title', 'select');


-- ============================================================================
-- Migration 20261217_51: comment delete by author, report target check, appeal and dismiss messages (Dec 17, 2026).
-- ============================================================================

-- Migration 51 (Dec 17, 2026): tester's signed-in round, part 2.
--  (10) Authors can delete their own comments: delete_my_comment(id) moves the
--       comment to the trash (soft delete), the same way posts are kept when
--       they are reported. Only the author may do it.
--  (12) A report must point at something that exists: a trigger refuses a
--       report about a made-up file, post, comment, user or profile picture.
--  (14) file_copyright_appeal: a removal appeal about anything that is not the
--       member's own removed item gets one generic answer.
--       dismiss_report: a person who may not dismiss reports is refused before
--       the function says whether the report exists.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

-- (10) ------------------------------------------------------------------
create or replace function public.delete_my_comment(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
begin
  if v_uid is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  select author_id into v_author from public.comments where id = p_id and deleted_at is null;
  -- Same answer for "not there" and "not yours".
  if v_author is null or v_author <> v_uid then
    raise exception 'That is not yours.' using errcode = '42501';
  end if;
  -- Same rule as writing: an account that is suspended or restricted cannot act.
  if not private.can_participate(v_uid) then
    raise exception 'This account cannot do that right now.' using errcode = '42501';
  end if;
  update public.comments
     set deleted_at = now(), deleted_by = v_uid, deleted_reason = 'author-deleted'
   where id = p_id and author_id = v_uid and deleted_at is null;
  perform private.drop_kb_for_comment(p_id);
end;
$$;
revoke execute on function public.delete_my_comment(uuid) from public, anon;
grant execute on function public.delete_my_comment(uuid) to authenticated;

-- (12) ------------------------------------------------------------------
create or replace function private.report_target_exists()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ok boolean;
begin
  if new.target_type = 'file' then
    select exists (select 1 from public.file_posts where id = new.target_id) into v_ok;
  elsif new.target_type = 'experience-post' then
    select exists (select 1 from public.experience_posts where id = new.target_id) into v_ok;
  elsif new.target_type = 'comment' then
    select exists (select 1 from public.comments where id = new.target_id) into v_ok;
  elsif new.target_type in ('user', 'profile-picture') then
    select exists (select 1 from public.profiles where id = new.target_id) into v_ok;
  else
    v_ok := false;
  end if;
  if not v_ok then
    raise exception 'That item does not exist.' using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke execute on function private.report_target_exists() from public, anon, authenticated;
drop trigger if exists reports_target_exists on public.reports;
create trigger reports_target_exists
  before insert on public.reports
  for each row execute function private.report_target_exists();

-- (14) ------------------------------------------------------------------
create or replace function public.file_copyright_appeal(p_user uuid, p_subject text, p_subject_id uuid, p_message text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from timestamptz;
  v_notice uuid;
  v_strike uuid;
  v_end timestamptz;
  v_id uuid;
begin
  perform private.require_server();
  if p_user is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  if p_message is null or char_length(btrim(p_message)) not between 10 and 3000 then
    raise exception 'Please explain in 10 to 3,000 characters.' using errcode = '22023';
  end if;
  if (select count(*) from public.copyright_appeals where user_id = p_user and created_at > now() - interval '1 day') >= 3 then
    raise exception 'You have sent several appeals today. Please wait a day.' using errcode = '22023';
  end if;
  if p_subject = 'strike' then
    select created_at, notice_id, id into v_from, v_notice, v_strike from public.copyright_strikes
     where id = p_subject_id and user_id = p_user and cleared_at is null;
    if v_from is null then raise exception 'That strike is not on your record.' using errcode = '22023'; end if;
  elsif p_subject = 'removal' then
    -- The ownership check is part of this lookup. Whatever the reason (no such
    -- notice, not removed, someone else's item), the answer is the same.
    select s.changed_at, s.notice_id into v_from, v_notice from public.content_states s
      join public.takedown_notices n on n.id = s.notice_id
     where s.notice_id = p_subject_id and s.state = 'removed' and s.target_type = n.target_type and s.target_id = n.target_id
       and private.item_author(case n.target_type when 'experience-post' then 'post' else n.target_type end, n.target_id) = p_user;
    if v_from is null then raise exception 'This appeal cannot be sent for that item.' using errcode = '22023'; end if;
  else
    raise exception 'Unknown kind of appeal.' using errcode = '22023';
  end if;
  v_end := private.appeal_window_end(v_from);
  if now() > v_end then raise exception 'The time to appeal this decision has ended.' using errcode = '22023'; end if;
  begin
    insert into public.copyright_appeals (appellant, user_id, subject, notice_id, strike_id, message, window_ends_at)
    values ('member', p_user, p_subject, v_notice, v_strike, btrim(p_message), v_end) returning id into v_id;
  exception when unique_violation then
    raise exception 'You already have an appeal open for this.' using errcode = '23505';
  end;
  perform private.notify_creators('A copyright appeal arrived.', 'copyright-appeal', jsonb_build_object('appeal_id', v_id));
  return jsonb_build_object('id', v_id, 'window_ends_at', v_end);
end;
$$;

create or replace function public.dismiss_report(p_report_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports;
  v_kind text;
  v_author uuid;
  v_reason public.moderation_reasons;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;

  -- Permission first: someone who may not dismiss any kind of report is refused
  -- before learning whether the report exists.
  if not (private.reviewer_can(v_uid, 'file', 'dismiss')
          or private.reviewer_can(v_uid, 'post', 'dismiss')
          or private.reviewer_can(v_uid, 'comment', 'dismiss')
          or private.reviewer_can(v_uid, 'user', 'dismiss')
          or private.reviewer_can(v_uid, 'picture', 'dismiss')) then
    raise exception 'You are not allowed to dismiss this kind of report.';
  end if;

  select * into v_report from public.reports where id = p_report_id and status = 'open';
  if not found then raise exception 'That report does not exist or is already settled.'; end if;

  v_kind := private.report_kind(v_report.target_type);
  if not private.reviewer_can(v_uid, v_kind, 'dismiss') then
    raise exception 'You are not allowed to dismiss this kind of report.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'dismiss' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  v_author := private.item_author(v_kind, v_report.target_id);
  if v_author = v_uid then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  update public.reports set status = 'dismissed' where id = p_report_id;

  perform private.log_activity(
    v_uid, 'dismiss-report', 'report', p_report_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'report_target_type', v_report.target_type,
                       'report_target_id', v_report.target_id, 'report_reason', v_report.reason)
  );
end;
$$;


-- ============================================================================
-- Migration 20261217_52: generic strike appeal message (Dec 17, 2026).
-- ============================================================================

-- Migration 52 (Dec 17, 2026): a strike appeal about a strike that is not the
-- member's own gets the same generic answer as a removal appeal, so the message
-- does not say whether the strike exists. Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.

CREATE OR REPLACE FUNCTION public.file_copyright_appeal(p_user uuid, p_subject text, p_subject_id uuid, p_message text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from timestamptz;
  v_notice uuid;
  v_strike uuid;
  v_end timestamptz;
  v_id uuid;
begin
  perform private.require_server();
  if p_user is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  if p_message is null or char_length(btrim(p_message)) not between 10 and 3000 then
    raise exception 'Please explain in 10 to 3,000 characters.' using errcode = '22023';
  end if;
  if (select count(*) from public.copyright_appeals where user_id = p_user and created_at > now() - interval '1 day') >= 3 then
    raise exception 'You have sent several appeals today. Please wait a day.' using errcode = '22023';
  end if;
  if p_subject = 'strike' then
    select created_at, notice_id, id into v_from, v_notice, v_strike from public.copyright_strikes
     where id = p_subject_id and user_id = p_user and cleared_at is null;
    if v_from is null then raise exception 'This appeal cannot be sent for that item.' using errcode = '22023'; end if;
  elsif p_subject = 'removal' then
    -- The ownership check is part of this lookup. Whatever the reason (no such
    -- notice, not removed, someone else's item), the answer is the same.
    select s.changed_at, s.notice_id into v_from, v_notice from public.content_states s
      join public.takedown_notices n on n.id = s.notice_id
     where s.notice_id = p_subject_id and s.state = 'removed' and s.target_type = n.target_type and s.target_id = n.target_id
       and private.item_author(case n.target_type when 'experience-post' then 'post' else n.target_type end, n.target_id) = p_user;
    if v_from is null then raise exception 'This appeal cannot be sent for that item.' using errcode = '22023'; end if;
  else
    raise exception 'Unknown kind of appeal.' using errcode = '22023';
  end if;
  v_end := private.appeal_window_end(v_from);
  if now() > v_end then raise exception 'The time to appeal this decision has ended.' using errcode = '22023'; end if;
  begin
    insert into public.copyright_appeals (appellant, user_id, subject, notice_id, strike_id, message, window_ends_at)
    values ('member', p_user, p_subject, v_notice, v_strike, btrim(p_message), v_end) returning id into v_id;
  exception when unique_violation then
    raise exception 'You already have an appeal open for this.' using errcode = '23505';
  end;
  perform private.notify_creators('A copyright appeal arrived.', 'copyright-appeal', jsonb_build_object('appeal_id', v_id));
  return jsonb_build_object('id', v_id, 'window_ends_at', v_end);
end;
$function$;


-- ============================================================================
-- Migration 20261217_53: only the person who pinned an item can unpin it (Dec 17, 2026).
-- ============================================================================

-- Migration 20261217_53: only the person who pinned an item can unpin it (Dec 17, 2026).
-- Before: migration 43 let the Creator unpin anyone's pin (when the Creator panel was unlocked).
-- Now: only the pinner can unpin their own pin. The Creator, reviewers and moderators have no override.
-- Unpinning everything on a board (no item id) still removes only the caller's own pins.
-- Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.
create or replace function public.unpin_my_item(p_board text, p_item_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if p_item_id is null then
    delete from public.verified_pins where user_id = v_uid and board = p_board;
    return;
  end if;
  if not exists (select 1 from public.verified_pins where board = p_board and item_id = p_item_id) then
    return;  -- already unpinned: nothing to do
  end if;
  if exists (select 1 from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id) then
    delete from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id;
  else
    raise exception 'Only the person who pinned it can unpin it.';
  end if;
end;
$$;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;

-- The table itself has no insert, update or delete policy (only public select), so a member
-- cannot remove a pin directly through the API; pins change only through the two functions above.


-- ============================================================================
-- Migration 20261217_54: custom kind of Experience post (Dec 17, 2026).
-- ============================================================================

-- Migration 20261217_54: a "Custom" kind of Experience post (Dec 17, 2026).
-- Adds category 'custom' and a short custom_kind (1 to 30 characters, trimmed,
-- plain text: no < or >, no line breaks or control characters). custom_kind is
-- set exactly when category is 'custom'. The custom kind is checked by the same
-- blocked-links list as the other post text. Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.

alter table public.experience_posts add column if not exists custom_kind text;

alter table public.experience_posts drop constraint if exists experience_posts_category_check;
alter table public.experience_posts add constraint experience_posts_category_check
  check (category in ('philosophy', 'starting-out', 'milestones', 'struggles', 'curriculum-reviews', 'reflections', 'just-sharing', 'question', 'videos', 'custom'));

create or replace function private.clean_custom_kind()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.custom_kind is not null then
    new.custom_kind := btrim(regexp_replace(new.custom_kind, '\s+', ' ', 'g'));
    if new.custom_kind = '' then new.custom_kind := null; end if;
  end if;
  if new.category is distinct from 'custom' then new.custom_kind := null; end if;
  return new;
end;
$$;
revoke execute on function private.clean_custom_kind() from public, anon, authenticated;

drop trigger if exists experience_posts_clean_custom_kind on public.experience_posts;
create trigger experience_posts_clean_custom_kind before insert or update on public.experience_posts
  for each row execute function private.clean_custom_kind();

alter table public.experience_posts drop constraint if exists experience_posts_custom_kind_check;
alter table public.experience_posts add constraint experience_posts_custom_kind_check
  check (
    (category = 'custom' and custom_kind is not null
      and char_length(custom_kind) between 1 and 30
      and custom_kind = btrim(custom_kind)
      and custom_kind !~ '[<>[:cntrl:]]')
    or (category is distinct from 'custom' and custom_kind is null)
  );

-- Members may write the custom kind when they create a post; everyone may read it.
grant insert (custom_kind) on public.experience_posts to authenticated;
grant select (custom_kind) on public.experience_posts to anon, authenticated;

-- Blocked-links check also reads the custom kind.
create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind']
    when 'comments' then array['body']
    when 'file_posts' then array['title', 'description', 'changelog']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;


-- ============================================================================
-- Migration 20261217_55: formatted (HTML) text from the new editor (Dec 17, 2026).
-- ============================================================================

-- Migration 20261217_55: formatted (HTML) text from the new editor (Dec 17, 2026).
-- Experience posts, Buzzora news and announcements live in experience_posts (body); file
-- descriptions live in file_posts (description). Each gets an HTML copy and a format flag:
--   *_format 'markdown' (default, every old row) -> shown from the plain column with RichText, as before
--   *_format 'html'                             -> shown from *_html (cleaned on the server)
-- The plain columns stay filled (made from the HTML on the server), so moderation, translation,
-- search, previews and the blocked-links check keep working unchanged.
-- Members get NO insert or update right on the HTML columns: only the hub's server (service role),
-- after cleaning the HTML, writes them. A trigger refuses an HTML change from a member's session too.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

alter table public.experience_posts add column if not exists body_html text;
alter table public.experience_posts add column if not exists body_format text not null default 'markdown';
alter table public.file_posts add column if not exists description_html text;
alter table public.file_posts add column if not exists description_format text not null default 'markdown';

alter table public.experience_posts drop constraint if exists experience_posts_body_format_check;
alter table public.experience_posts add constraint experience_posts_body_format_check
  check (body_format in ('markdown', 'html') and ((body_format = 'html') = (body_html is not null)));
alter table public.experience_posts drop constraint if exists experience_posts_body_html_len;
alter table public.experience_posts add constraint experience_posts_body_html_len
  check (body_html is null or char_length(body_html) between 1 and 100000);

alter table public.file_posts drop constraint if exists file_posts_description_format_check;
alter table public.file_posts add constraint file_posts_description_format_check
  check (description_format in ('markdown', 'html') and ((description_format = 'html') = (description_html is not null)));
alter table public.file_posts drop constraint if exists file_posts_description_html_len;
alter table public.file_posts add constraint file_posts_description_html_len
  check (description_html is null or char_length(description_html) between 1 and 100000);

-- Everyone may read them (the pages clean the HTML again before showing it).
grant select (body_html, body_format) on public.experience_posts to anon, authenticated;
grant select (description_html, description_format) on public.file_posts to anon, authenticated;
-- No write rights for members (no insert or update grant on these columns), stated plainly:
revoke insert (body_html, body_format), update (body_html, body_format) on public.experience_posts from anon, authenticated;
revoke insert (description_html, description_format), update (description_html, description_format) on public.file_posts from anon, authenticated;

-- Second lock: even through a database function run for a member, the HTML can only be set by
-- the hub's server (service role, or no signed-in session at all, as in server jobs).
create or replace function private.html_only_from_server()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_changed boolean;
begin
  if tg_table_name = 'experience_posts' then
    v_changed := case when tg_op = 'INSERT' then new.body_html is not null or new.body_format <> 'markdown'
                      else new.body_html is distinct from old.body_html or new.body_format is distinct from old.body_format end;
  else
    v_changed := case when tg_op = 'INSERT' then new.description_html is not null or new.description_format <> 'markdown'
                      else new.description_html is distinct from old.description_html or new.description_format is distinct from old.description_format end;
  end if;
  if v_changed and v_role in ('anon', 'authenticated') then
    raise exception 'Formatted text can only be saved through the hub.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.html_only_from_server() from public, anon, authenticated;

drop trigger if exists experience_posts_html_only_from_server on public.experience_posts;
create trigger experience_posts_html_only_from_server before insert or update on public.experience_posts
  for each row execute function private.html_only_from_server();
drop trigger if exists file_posts_html_only_from_server on public.file_posts;
create trigger file_posts_html_only_from_server before insert or update on public.file_posts
  for each row execute function private.html_only_from_server();

-- Blocked-links check also reads the HTML (link addresses live in href).
create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind', 'body_html']
    when 'comments' then array['body']
    when 'file_posts' then array['title', 'description', 'changelog', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ============================================================================
-- Migration 57: Rich-text HTML comments and author comment editing
-- ============================================================================

-- Migration 20261218_57: rich-text HTML comments and author comment editing (Dec 18, 2026).
-- Mirrors migration 55 for public.comments:
--   * body_format 'markdown' (default, every old comment) -> shown from body with RichText
--   * body_format 'html'                                  -> shown from body_html (cleaned on the server)
--   * updated_at tracks when the author edited a comment or reply.
-- Plain text stays in body so translation, moderation, search, and blocked-links checks keep working.
-- Members can update their own active comments' body/updated_at via RLS (active & not restricted),
-- while body_html and body_format remain server-only (revoked column grants + trigger guard).
-- Blocked-links trigger also checks comments.body_html.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

alter table public.comments add column if not exists body_html text;
alter table public.comments add column if not exists body_format text not null default 'markdown';
alter table public.comments add column if not exists updated_at timestamptz;

alter table public.comments drop constraint if exists comments_body_format_check;
alter table public.comments add constraint comments_body_format_check
  check (body_format in ('markdown', 'html') and ((body_format = 'html') = (body_html is not null)));
alter table public.comments drop constraint if exists comments_body_html_len;
alter table public.comments add constraint comments_body_html_len
  check (body_html is null or char_length(body_html) between 1 and 50000);

grant select (body_html, body_format, updated_at) on public.comments to anon, authenticated;
grant update (body, updated_at) on public.comments to authenticated;
revoke insert (body_html, body_format, updated_at), update (body_html, body_format) on public.comments from anon, authenticated;

drop policy if exists "authors can edit own comments" on public.comments;
create policy "authors can edit own comments" on public.comments
  for update
  using (auth.uid() = author_id and deleted_at is null and private.can_participate(auth.uid()))
  with check (auth.uid() = author_id and deleted_at is null and private.can_participate(auth.uid()));

create or replace function private.html_only_from_server()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_changed boolean;
begin
  if tg_table_name in ('experience_posts', 'comments') then
    v_changed := case when tg_op = 'INSERT' then new.body_html is not null or new.body_format <> 'markdown'
                      else new.body_html is distinct from old.body_html or new.body_format is distinct from old.body_format end;
  else
    v_changed := case when tg_op = 'INSERT' then new.description_html is not null or new.description_format <> 'markdown'
                      else new.description_html is distinct from old.description_html or new.description_format is distinct from old.description_format end;
  end if;
  if v_changed and v_role in ('anon', 'authenticated') then
    raise exception 'Formatted text can only be saved through the hub.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.html_only_from_server() from public, anon, authenticated;

drop trigger if exists comments_html_only_from_server on public.comments;
create trigger comments_html_only_from_server before insert or update on public.comments
  for each row execute function private.html_only_from_server();

create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind', 'body_html']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'changelog', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ============================================================================
-- Migration 58: report notifications (Open/Done sync & Deacon scope) + daily email
-- ============================================================================

-- Migration 20261218_58: In-app report notifications (with Open/Done sync & Deacon scope)
-- and daily unresolved-reports email recipients RPC.
--
-- Rules:
--   1. Every submitted report notifies Creator, Watchers, and Deacons
--      (Deacons receive posts, comments, and profile pictures ONLY — never files or accounts).
--   2. Each report notification carries report_status ('open' | 'done') in data and body,
--      and stays automatically in sync whenever public.reports.status changes
--      (resolved, dismissed, or reopened on undo).
--   3. public.staff_report_email_targets() is service_role-only for the daily cron email.

create index if not exists notifications_report_id_idx
  on public.notifications ((data ->> 'report_id'))
  where kind = 'report-filed';

create or replace function private.notify_report_filed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := private.report_kind(new.target_type);
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then 'Open' else 'Done' end;
  v_urgent boolean := coalesce(new.urgent, false);
  v_body text := format(
    '%s (%s): a %s was reported (%s).',
    case when v_urgent then 'Urgent report' else 'New report' end,
    v_status_label,
    v_kind,
    new.reason
  );
  v_data jsonb := jsonb_build_object(
    'report_id', new.id,
    'target_type', new.target_type,
    'item_kind', v_kind,
    'reason', new.reason,
    'urgent', v_urgent,
    'report_status', v_status
  );
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id, v_body, 'report-filed', v_data
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
   where p.account_status = 'active'
     and (
       r.role in ('creator', 'watcher')
       or (r.role = 'deacon' and new.target_type in ('experience-post', 'comment', 'profile-picture'))
     );
  return new;
end;
$$;
revoke execute on function private.notify_report_filed() from public, anon, authenticated;

-- Replace the older urgent-only trigger so urgent reports produce one unified report-filed
-- notification (with urgent: true and Open/Done status) instead of duplicates for the Creator.
drop trigger if exists reports_urgent_notify on public.reports;
drop trigger if exists reports_filed_notify on public.reports;
create trigger reports_filed_notify
  after insert on public.reports
  for each row execute function private.notify_report_filed();

create or replace function private.sync_report_notification_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then '(Open)' else '(Done)' end;
begin
  update public.notifications
     set data = jsonb_set(coalesce(data, '{}'::jsonb), '{report_status}', to_jsonb(v_status), true),
         body = regexp_replace(body, '\((Open|Done)\)', v_status_label)
   where kind = 'report-filed'
     and data ->> 'report_id' = new.id::text;
  return new;
end;
$$;
revoke execute on function private.sync_report_notification_status() from public, anon, authenticated;

drop trigger if exists reports_status_sync_notify on public.reports;
create trigger reports_status_sync_notify
  after update of status on public.reports
  for each row
  when (old.status is distinct from new.status)
  execute function private.sync_report_notification_status();

-- Active staff recipients for the daily unresolved-reports email (service_role only).
-- Returns each staff member once with their highest reviewer role (creator > watcher > deacon).
create or replace function public.staff_report_email_targets()
returns table (user_id uuid, email text, language text, top_role text)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (p.id)
         p.id as user_id,
         u.email::text as email,
         p.language as language,
         r.role as top_role
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
    join auth.users u on u.id = p.id
   where r.role in ('creator', 'watcher', 'deacon')
     and p.account_status = 'active'
     and u.email is not null
     and u.email_confirmed_at is not null
   order by p.id,
            case r.role when 'creator' then 1 when 'watcher' then 2 else 3 end;
$$;
revoke execute on function public.staff_report_email_targets() from public, anon, authenticated;
grant execute on function public.staff_report_email_targets() to service_role;

-- ============================================================================
-- Migration 59: link safety (https-only, shorteners, feed-source blocklist sync)
-- ============================================================================

-- Migration 20261218_59: Free link-safety upgrade (https:// only, URL shorteners blocked,
-- and source-tagged public phishing/malware feed sync into public.blocked_links).
--
-- Rules:
--   1. public.blocked_links gets a source column ('manual' | 'urlhaus' | 'openphish'), default 'manual'.
--   2. private.refuse_blocked_links() rejects:
--        - plain http:// links (while keeping mailto: and https:// allowed)
--        - common opaque URL shorteners (bit.ly, tinyurl.com, t.co, etc.)
--        - any domain/URL in public.blocked_links (manual or synced feed)
--   3. public.sync_blocked_links_feed(p_source, p_domains, p_reason) is service_role-only,
--      replaces ONLY stale rows for that feed source, and NEVER touches or overwrites 'manual' rows.

alter table public.blocked_links
  add column if not exists source text not null default 'manual';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.blocked_links'::regclass
       and conname = 'blocked_links_source_check'
  ) then
    alter table public.blocked_links
      add constraint blocked_links_source_check
      check (source in ('manual', 'urlhaus', 'openphish'));
  end if;
end $$;

create index if not exists blocked_links_source_idx on public.blocked_links (source);

create or replace function private.shortener_in(p_text text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_shorteners constant text[] := array[
    'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly',
    'cutt.ly', 'rb.gy', 'shorturl.at', 'rebrand.ly', 'tiny.cc', 'v.gd',
    'bit.do', 's.id', 'lnkd.in', 't.ly', 'clck.ru', 'adf.ly', 'short.io',
    'bl.ink', 'snip.ly'
  ];
  v_link text;
  v_host text;
  v_s text;
begin
  if p_text is null or p_text = '' then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_host := split_part(split_part(v_link, '/', 1), ':', 1);
    foreach v_s in array v_shorteners loop
      if v_host = v_s or right(v_host, char_length(v_s) + 1) = '.' || v_s then
        return v_s;
      end if;
    end loop;
  end loop;
  return null;
end;
$$;
revoke execute on function private.shortener_in(text) from public, anon, authenticated;

create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text := '';
  v_old_text text := '';
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'body_html', 'link_url']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;

  -- 1. Reject plain http:// links (https:// and mailto: remain allowed).
  if v_text ~* 'http://[^\s<>"'')\]]+' then
    raise exception 'Only https:// links are allowed here. Please change http:// to https://.' using errcode = 'P0001';
  end if;

  -- 2. Reject common opaque URL shorteners.
  if private.shortener_in(v_text) is not null then
    raise exception 'Shortened links are not allowed here. Please paste the full https:// link.' using errcode = 'P0001';
  end if;

  -- 3. Reject any domain or URL on the hub's block list (manual or synced feeds).
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;
revoke execute on function private.refuse_blocked_links() from public, anon, authenticated;

-- Sync one public threat feed ('urlhaus' or 'openphish') into public.blocked_links.
-- Replaces ONLY stale rows for p_source, never touches or overwrites 'manual' entries or other feeds.
create or replace function public.sync_blocked_links_feed(
  p_source text,
  p_domains text[],
  p_reason text default 'Public phishing/malware blocklist feed'
)
returns table (inserted_count integer, removed_count integer, total_source_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then
    v_reason := 'Public phishing/malware blocklist feed';
  end if;

  select coalesce(array_agg(distinct d), array[]::text[])
    into v_clean
    from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
    cross join lateral (select private.normalize_link(val) as d) n
   where d is not null
     and char_length(d) between 3 and 253
     and d !~ '\s'
     and d !~ '/'
     and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$';

  -- Guard: never wipe a feed if caller accidentally passed an empty list.
  if coalesce(array_length(v_clean, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links where source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links
   where source = p_source
     and not (pattern = any(v_clean));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source
    from unnest(v_clean) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  select count(*) into v_total from public.blocked_links where source = p_source;
  return query select v_inserted, v_removed, v_total;
end;
$$;
revoke execute on function public.sync_blocked_links_feed(text, text[], text) from public, anon, authenticated;
grant execute on function public.sync_blocked_links_feed(text, text[], text) to service_role;

-- ============================================================================
-- Migration 61 & 62 (Dec 19, 2026)
-- ============================================================================

-- Migration 20261219_61: Self-follow DB guard + follow counters + redesigned/custom avatar rings
-- Idempotent (safe to run multiple times).

-- 1. Self-follow DB guard: remove any accidental self-follow rows, enforce CHECK + RLS.
delete from public.follows where follower_id = followee_id;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.follows'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%follower_id <> followee_id%'
  ) then
    alter table public.follows
      add constraint follows_no_self_follow check (follower_id <> followee_id);
  end if;
end;
$$;

drop policy if exists "users manage their own follows" on public.follows;
create policy "users manage their own follows" on public.follows
  for all
  using (auth.uid() = follower_id)
  with check (auth.uid() = follower_id and follower_id <> followee_id);

-- Keep profiles.followers_count and profiles.following_count in sync with public.follows.
create or replace function private.sync_follow_counts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles set following_count = following_count + 1 where id = new.follower_id;
    update public.profiles set followers_count = followers_count + 1 where id = new.followee_id;
    return new;
  elsif tg_op = 'DELETE' then
    update public.profiles set following_count = greatest(0, following_count - 1) where id = old.follower_id;
    update public.profiles set followers_count = greatest(0, followers_count - 1) where id = old.followee_id;
    return old;
  end if;
  return null;
end;
$$;
revoke execute on function private.sync_follow_counts() from public, anon, authenticated;

drop trigger if exists follows_sync_counts on public.follows;
create trigger follows_sync_counts
  after insert or delete on public.follows
  for each row execute function private.sync_follow_counts();

-- 2. Redesigned avatar rings + custom uploaded avatar ring support.
alter table public.profiles add column if not exists avatar_ring_path text;

grant select (avatar_ring_path) on public.profiles to anon, authenticated;

alter table public.profiles drop constraint if exists profiles_profile_frame_check;
alter table public.profiles add constraint profiles_profile_frame_check
  check (profile_frame in ('none', 'gold', 'leaf', 'sky', 'double', 'rose', 'aurora', 'custom'));

-- Update remove_profile_picture so moderation can remove BOTH reported profile pictures
-- and custom avatar rings. Returns all removed R2 paths separated by '|' (empty string if none).
create or replace function public.remove_profile_picture(p_user_id uuid, p_report_id uuid)
returns text
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports;
  v_old_avatar text;
  v_old_ring text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'picture', 'delete') then raise exception 'You are not allowed to do this.'; end if;
  if p_user_id = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;
  select * into v_report from public.reports where id = p_report_id and status = 'open' and target_type = 'profile-picture' and target_id = p_user_id;
  if not found then raise exception 'That report does not exist or is already settled.'; end if;

  select avatar_path, avatar_ring_path into v_old_avatar, v_old_ring from public.profiles where id = p_user_id;
  update public.profiles
     set avatar_path = null,
         avatar_ring_path = null,
         profile_frame = case when profile_frame = 'custom' then 'none' else profile_frame end
   where id = p_user_id;
  update public.reports set status = 'resolved' where target_type = 'profile-picture' and target_id = p_user_id and status = 'open';
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id,
          'Please change your profile picture. It broke the hub''s content policy: No graphic, sexual, or adult content. We removed it, and you can choose a new one in your profile.',
          'profile-picture-removed', '{}'::jsonb);
  perform private.log_activity(v_uid, 'picture-removed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('report_id', p_report_id));
  return nullif(concat_ws('|', nullif(v_old_avatar, ''), nullif(v_old_ring, '')), '');
end;
$$;


-- Migration 20261219_62: Upload lifecycle (no orphan posts + defer one-time lift) & Report dedupe + self-report DB guard
-- Idempotent (safe to run multiple times).

-- 1. Incomplete upload posts stay hidden until /api/upload/complete succeeds.
alter table public.file_posts
  add column if not exists upload_status text not null default 'ready';

alter table public.file_posts drop constraint if exists file_posts_upload_status_check;
alter table public.file_posts add constraint file_posts_upload_status_check
  check (upload_status in ('uploading', 'ready'));

alter table public.file_posts
  add column if not exists uses_one_time_lift boolean not null default false;

create index if not exists file_posts_upload_status_idx
  on public.file_posts (upload_status, created_at)
  where upload_status = 'uploading';

-- Update public read policy so incomplete uploads are visible only to their author.
drop policy if exists "file posts are publicly readable" on public.file_posts;
create policy "file posts are publicly readable" on public.file_posts
  for select
  using (
    deleted_at is null
    and private.author_is_active(author_id)
    and (upload_status = 'ready' or auth.uid() = author_id)
  );

-- Update create_file_post to accept upload_status and uses_one_time_lift (with safe defaults).
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text);
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean);
create or replace function public.create_file_post(
  p_author uuid,
  p_title text,
  p_description text,
  p_section text,
  p_media_type text,
  p_authorship text,
  p_remix_of uuid,
  p_made_with_ai boolean,
  p_licence text default 'cc-by-nc-4.0',
  p_upload_status text default 'ready',
  p_uses_one_time_lift boolean default false
)
returns setof public.file_posts
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_status text := case when p_upload_status = 'uploading' then 'uploading' else 'ready' end;
begin
  perform private.require_server();
  if not private.can_participate(p_author) then
    raise exception 'This account cannot post right now.' using errcode = '42501';
  end if;
  if (select count(*) from public.file_posts where author_id = p_author and upload_status = 'ready' and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can share up to 30 file posts a day. Please try again tomorrow.';
  end if;
  if p_licence is null or p_licence not in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0') then
    p_licence := 'cc-by-nc-4.0';
  end if;
  return query
  insert into public.file_posts (
    author_id, title, description, section, media_type, authorship, remix_of_post_id,
    made_with_ai, licence, upload_status, uses_one_time_lift
  )
  values (
    p_author, p_title, p_description, p_section, p_media_type, p_authorship, p_remix_of,
    coalesce(p_made_with_ai, false), p_licence, v_status, coalesce(p_uses_one_time_lift, false)
  )
  returning *;
end;
$$;
revoke execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean) from public, anon, authenticated;
grant execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean) to service_role;

-- Server-only cleanup of stale abandoned upload posts (older than p_max_age).
-- Returns deleted staging keys and multipart upload ids so cron can also purge R2 staging.
create or replace function public.purge_abandoned_uploads(p_max_age interval default interval '4 hours')
returns table (
  post_id uuid,
  author_id uuid,
  staging_key text,
  multipart_upload_id text,
  size_bytes bigint
)
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  with stale as (
    select fp.id, fp.author_id
      from public.file_posts fp
     where fp.upload_status = 'uploading'
       and fp.created_at < now() - p_max_age
  ),
  assets as (
    select fa.file_post_id, s.author_id, fa.staging_key, fa.multipart_upload_id, coalesce(fa.size_bytes, 0)::bigint as size_bytes
      from public.file_assets fa
      join stale s on s.id = fa.file_post_id
  ),
  removed as (
    delete from public.file_posts fp
     using stale s
     where fp.id = s.id
    returning fp.id
  )
  select s.id as post_id,
         s.author_id,
         a.staging_key,
         a.multipart_upload_id,
         coalesce(a.size_bytes, 0)::bigint as size_bytes
    from stale s
    left join assets a on a.file_post_id = s.id;
end;
$$;
revoke execute on function public.purge_abandoned_uploads(interval) from public, anon, authenticated;
grant execute on function public.purge_abandoned_uploads(interval) to service_role;

-- 2. Deduplicate open reports per (reported_by, target_type, target_id) + block self-reports in DB.
with ranked as (
  select id,
         row_number() over (partition by reported_by, target_type, target_id order by created_at asc, id asc) as rn
    from public.reports
   where status = 'open'
     and reported_by is not null
)
update public.reports r
   set status = 'dismissed'
  from ranked
 where r.id = ranked.id
   and ranked.rn > 1;

create unique index if not exists reports_open_unique_idx
  on public.reports (reported_by, target_type, target_id)
  where status = 'open' and reported_by is not null;

create or replace function private.block_self_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if new.reported_by is null then
    return new;
  end if;

  if new.target_type in ('user', 'profile-picture') then
    v_owner := new.target_id;
  elsif new.target_type = 'experience-post' then
    select author_id into v_owner from public.experience_posts where id = new.target_id;
  elsif new.target_type = 'file' then
    select author_id into v_owner from public.file_posts where id = new.target_id;
  elsif new.target_type = 'comment' then
    select author_id into v_owner from public.comments where id = new.target_id;
  end if;

  if v_owner is not null and v_owner = new.reported_by then
    raise exception 'You cannot report your own content.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;
revoke execute on function private.block_self_report() from public, anon, authenticated;

drop trigger if exists reports_block_self_report on public.reports;
create trigger reports_block_self_report
  before insert on public.reports
  for each row execute function private.block_self_report();


-- Migration 63: Media placement (left/right/center text wrap), comment notifications
-- (Experience, Files, Buzzora — excluding self-comments), file post replacement updates/changelog,
-- and external link hosts for >50 MB Choice 2 (Google Drive, Dropbox, MEGA; GitHub already present).
-- Fully idempotent; safe to run multiple times.

-- 1. Word/Pages-style image placement on post_media ('center' | 'left' | 'right')
alter table public.post_media
  add column if not exists placement text not null default 'center';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'post_media_placement_check'
      and conrelid = 'public.post_media'::regclass
  ) then
    alter table public.post_media
      add constraint post_media_placement_check
      check (placement in ('center', 'left', 'right'));
  end if;
end $$;

-- 2. Comment notifications to post/file/Buzzora owner (excluding self-comments)
create or replace function private.notify_comment_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_title text;
  v_board text;
  v_href text;
  v_target_kind text;
  v_target_label text;
  v_commenter text;
begin
  if new.parent_type = 'file' then
    select author_id, title
      into v_owner, v_title
      from public.file_posts
      where id = new.parent_id;
    v_href := '/files/' || new.parent_id::text;
    v_target_kind := 'file';
    v_target_label := 'file';
  elsif new.parent_type = 'experience-post' then
    select case when board = 'buzzora' then posted_by else author_id end, title, board
      into v_owner, v_title, v_board
      from public.experience_posts
      where id = new.parent_id;
    if v_board = 'buzzora' then
      v_href := '/buzzora/' || new.parent_id::text;
      v_target_kind := 'buzzora';
      v_target_label := 'Buzzora post';
    else
      v_href := '/experience/' || new.parent_id::text;
      v_target_kind := 'post';
      v_target_label := 'post';
    end if;
  else
    return new;
  end if;

  if v_owner is null or v_owner = new.author_id then
    return new;
  end if;

  select coalesce(nullif(btrim(display_name), ''), nullif(btrim(name), ''), 'Someone')
    into v_commenter
    from public.profiles
    where id = new.author_id;
  v_commenter := coalesce(v_commenter, 'Someone');

  insert into public.notifications (user_id, body, kind, data)
  values (
    v_owner,
    v_commenter || ' commented on your ' || v_target_label ||
      case when coalesce(btrim(v_title), '') <> '' then ': "' || left(btrim(v_title), 80) || '"' else '.' end,
    'new-comment',
    jsonb_build_object(
      'commenter_name', v_commenter,
      'target_kind', v_target_kind,
      'target_id', new.parent_id,
      'comment_id', new.id,
      'title', left(coalesce(btrim(v_title), ''), 120),
      'href', v_href
    )
  );
  return new;
end;
$$;

drop trigger if exists comments_notify_owner on public.comments;
create trigger comments_notify_owner
  after insert on public.comments
  for each row execute function private.notify_comment_owner();

-- 3. File post replacement updates / changelog & asset replacement link
alter table public.file_assets
  add column if not exists replaces_asset_id uuid references public.file_assets(id) on delete set null;

create table if not exists public.file_post_updates (
  id uuid primary key default gen_random_uuid(),
  file_post_id uuid not null references public.file_posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  note text not null check (char_length(btrim(note)) between 1 and 2000),
  version text check (version is null or char_length(btrim(version)) <= 60),
  update_date date,
  old_file_name text,
  new_file_name text,
  created_at timestamptz not null default now()
);

create index if not exists file_post_updates_post_idx
  on public.file_post_updates (file_post_id, created_at desc);

alter table public.file_post_updates enable row level security;

drop policy if exists "file post updates are readable with their post" on public.file_post_updates;
create policy "file post updates are readable with their post"
  on public.file_post_updates for select
  using (
    exists (
      select 1 from public.file_posts fp
      where fp.id = file_post_updates.file_post_id
    )
  );

drop policy if exists "authors can record file post updates" on public.file_post_updates;
create policy "authors can record file post updates"
  on public.file_post_updates for insert
  to authenticated
  with check (
    auth.uid() = author_id
    and exists (
      select 1 from public.file_posts fp
      where fp.id = file_post_updates.file_post_id
        and fp.author_id = auth.uid()
    )
  );

grant select on public.file_post_updates to anon, authenticated;
grant insert on public.file_post_updates to authenticated;
grant all on public.file_post_updates to service_role;

-- 4. External link hosts for >50 MB Choice 2 (Google Drive, Dropbox, MEGA; GitHub already present)
insert into public.approved_link_hosts (host, name, active) values
  ('drive.google.com', 'Google Drive', true),
  ('dropbox.com', 'Dropbox', true),
  ('mega.nz', 'MEGA', true)
on conflict (host) do update set active = true;

-- Migration 64: QA fixes for 010eeee (Dec 19, 2026)
--   1. Column-level SELECT grant audit & fix: grant SELECT (upload_status) on public.file_posts
--      to anon, authenticated (missed when mig 62 added upload_status after mig 50 revoked table-level SELECT),
--      and idempotently re-ensure public column grants from migs 54-61 on partial-select tables.
--   2. Link safety: block common open-redirect wrappers (google.com/url, l.facebook.com, youtube.com/redirect, etc.),
--      restore Buzzora sources & custom_kind and file_posts.changelog in private.refuse_blocked_links()
--      (dropped in mig 59), and attach link-safety trigger to public.file_post_updates (note).
--   3. Dedupe comment + reply notifications in private.notify_comment_owner() so replying to a
--      post/file owner's own comment sends 1 notification (comment-reply), not 2.
-- Fully idempotent; safe to run multiple times.

-- 1. Column-level SELECT grants on partial-select tables
grant select (upload_status, description_html, description_format) on public.file_posts to anon, authenticated;
grant select (custom_kind, body_html, body_format) on public.experience_posts to anon, authenticated;
grant select (avatar_ring_path) on public.profiles to anon, authenticated;
grant select (body_html, body_format, updated_at) on public.comments to anon, authenticated;

-- 2. Open-redirect wrapper detection (normal paths like google.com/drive or youtube.com/watch remain allowed)
create or replace function private.redirector_in(p_text text)
returns text
language plpgsql
immutable
as $$
declare
  v_host_only constant text[] := array[
    'out.reddit.com', 'exit.sc', 'href.li', 'dereferer.me', 'anonym.to',
    'l.facebook.com', 'lm.facebook.com', 'l.instagram.com', 'l.messenger.com'
  ];
  v_host_paths constant text[] := array[
    'google.com/url',
    'youtube.com/redirect',
    'facebook.com/l.php',
    'vk.com/away.php',
    't.umblr.com/redirect',
    'steamcommunity.com/linkfilter',
    'slack-redir.net/link',
    'bing.com/ck/a',
    'duckduckgo.com/l/'
  ];
  v_link text;
  v_host text;
  v_path text;
  v_slash integer;
  v_h text;
  v_hp text;
  v_req_host text;
  v_req_path text;
begin
  if p_text is null or p_text = '' then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_slash := strpos(v_link, '/');
    if v_slash > 0 then
      v_host := split_part(left(v_link, v_slash - 1), ':', 1);
      v_path := substr(v_link, v_slash);
    else
      v_host := split_part(v_link, ':', 1);
      v_path := '';
    end if;

    foreach v_h in array v_host_only loop
      if v_host = v_h or right(v_host, char_length(v_h) + 1) = '.' || v_h then
        return v_h;
      end if;
    end loop;

    if v_path <> '' then
      foreach v_hp in array v_host_paths loop
        v_req_host := split_part(v_hp, '/', 1);
        v_req_path := substr(v_hp, strpos(v_hp, '/'));
        if (v_host = v_req_host or right(v_host, char_length(v_req_host) + 1) = '.' || v_req_host)
           and (
             v_path = v_req_path
             or left(v_path, char_length(v_req_path) + 1) = v_req_path || '?'
             or left(v_path, char_length(v_req_path) + 1) = v_req_path || '/'
             or (right(v_req_path, 1) = '/' and left(v_path, char_length(v_req_path)) = v_req_path)
           ) then
          return v_hp;
        end if;
      end loop;
    end if;
  end loop;
  return null;
end;
$$;
revoke execute on function private.redirector_in(text) from public, anon, authenticated;

-- Restore Buzzora sources & custom_kind, file_posts.changelog, and add file_post_updates.note
create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text := '';
  v_old_text text := '';
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'body_html', 'link_url', 'sources', 'custom_kind']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'description_html', 'changelog']
    when 'file_assets' then array['link_url']
    when 'file_post_updates' then array['note']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;

  -- 1. Reject plain http:// links (https:// and mailto: remain allowed).
  if v_text ~* 'http://[^\s<>"'')\]]+' then
    raise exception 'Only https:// links are allowed here. Please change http:// to https://.' using errcode = 'P0001';
  end if;

  -- 2. Reject common opaque URL shorteners.
  if private.shortener_in(v_text) is not null then
    raise exception 'Shortened links are not allowed here. Please paste the full https:// link.' using errcode = 'P0001';
  end if;

  -- 3. Reject common open-redirect wrappers.
  if private.redirector_in(v_text) is not null then
    raise exception 'Redirect links are not allowed here. Please paste the direct https:// destination link.' using errcode = 'P0001';
  end if;

  -- 4. Reject any domain or URL on the hub's block list (manual or synced feeds).
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists file_post_updates_refuse_blocked_links on public.file_post_updates;
create trigger file_post_updates_refuse_blocked_links
  before insert or update on public.file_post_updates
  for each row execute function private.refuse_blocked_links();

-- 3. Dedupe comment + reply (and question-answered) notifications to post/file/Buzzora owner
create or replace function private.notify_comment_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_title text;
  v_board text;
  v_category text;
  v_href text;
  v_target_kind text;
  v_target_label text;
  v_commenter text;
  v_parent_comment_author uuid;
begin
  if new.parent_type = 'file' then
    select author_id, title
      into v_owner, v_title
      from public.file_posts
      where id = new.parent_id;
    v_href := '/files/' || new.parent_id::text;
    v_target_kind := 'file';
    v_target_label := 'file';
  elsif new.parent_type = 'experience-post' then
    select case when board = 'buzzora' then posted_by else author_id end, title, board, category
      into v_owner, v_title, v_board, v_category
      from public.experience_posts
      where id = new.parent_id;
    if v_board = 'buzzora' then
      v_href := '/buzzora/' || new.parent_id::text;
      v_target_kind := 'buzzora';
      v_target_label := 'Buzzora post';
    else
      v_href := '/experience/' || new.parent_id::text;
      v_target_kind := 'post';
      v_target_label := 'post';
    end if;
  else
    return new;
  end if;

  if v_owner is null or v_owner = new.author_id then
    return new;
  end if;

  -- If this is a reply to the post/file owner's own comment, comments_reply_notify already notifies them.
  if new.parent_comment_id is not null then
    select author_id into v_parent_comment_author
      from public.comments
      where id = new.parent_comment_id;
    if v_parent_comment_author = v_owner then
      return new;
    end if;
  -- If this is a top-level answer on a question post, comments_question_answered already notifies the asker.
  elsif new.parent_type = 'experience-post' and v_category = 'question' then
    return new;
  end if;

  select coalesce(nullif(btrim(display_name), ''), nullif(btrim(name), ''), 'Someone')
    into v_commenter
    from public.profiles
    where id = new.author_id;
  v_commenter := coalesce(v_commenter, 'Someone');

  insert into public.notifications (user_id, body, kind, data)
  values (
    v_owner,
    v_commenter || ' commented on your ' || v_target_label ||
      case when coalesce(btrim(v_title), '') <> '' then ': "' || left(btrim(v_title), 80) || '"' else '.' end,
    'new-comment',
    jsonb_build_object(
      'commenter_name', v_commenter,
      'target_kind', v_target_kind,
      'target_id', new.parent_id,
      'comment_id', new.id,
      'title', left(coalesce(btrim(v_title), ''), 120),
      'href', v_href
    )
  );
  return new;
end;
$$;

-- === Migration 65: Live retest fixes for warnings & reports ===
-- Migration 65: Live retest fixes for warnings & reports (1f4c92b follow-up)
-- 1. Account reports (target_type = 'user') notify Creator ONLY (exclude Watchers).
-- 2. Warning bell notifications include href = '/appeal'.
-- 3. Reaching 5 Red warnings automatically creates an open account_referral and notifies Creator.

create or replace function private.notify_report_filed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := private.report_kind(new.target_type);
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then 'Open' else 'Done' end;
  v_urgent boolean := coalesce(new.urgent, false);
  v_body text := format(
    '%s (%s): a %s was reported (%s).',
    case when v_urgent then 'Urgent report' else 'New report' end,
    v_status_label,
    v_kind,
    new.reason
  );
  v_data jsonb := jsonb_build_object(
    'report_id', new.id,
    'target_type', new.target_type,
    'item_kind', v_kind,
    'reason', new.reason,
    'urgent', v_urgent,
    'report_status', v_status,
    'href', case when new.target_type = 'user' then '/creator' else '/watcher' end
  );
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id, v_body, 'report-filed', v_data
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
   where p.account_status = 'active'
     and (
       r.role = 'creator'
       or (r.role = 'watcher' and new.target_type <> 'user')
       or (r.role = 'deacon' and new.target_type in ('experience-post', 'comment', 'profile-picture'))
     );
  return new;
end;
$$;
revoke execute on function private.notify_report_filed() from public, anon, authenticated;

drop trigger if exists reports_urgent_notify on public.reports;
drop trigger if exists reports_filed_notify on public.reports;
create trigger reports_filed_notify
  after insert on public.reports
  for each row execute function private.notify_report_filed();


create or replace function public.warn_user(p_kind text, p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
  v_row jsonb;
  v_reason public.moderation_reasons;
  v_before integer;
  v_after integer;
  v_warning uuid;
  v_reports uuid[];
  v_restricted boolean := false;
  v_body text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'warn') then raise exception 'You are not allowed to warn about this kind of item.'; end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'warn' = any (applies_to) and level is not null;
  if not found then raise exception 'Pick a reason from the list.'; end if;

  select o_author, o_row into v_author, v_row from private.item_snapshot(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  select red into v_before from private.warning_counts(v_author);

  insert into public.warnings (user_id, item_kind, item_id, reason_code, level, issued_by, issued_role, snapshot)
  values (v_author, p_kind, p_id, p_reason, v_reason.level, v_uid, private.top_reviewer_role(v_uid), v_row)
  returning id into v_warning;

  select red into v_after from private.warning_counts(v_author);
  v_reports := private.settle_reports(p_kind, p_id);
  perform private.clear_pins_for_item(p_kind, p_id);

  -- Crossing 3 red starts the one-week restriction, once.
  if coalesce(v_before, 0) < 3 and v_after >= 3 then
    insert into public.restrictions (user_id, caused_by_warning, set_by, ends_at)
    values (v_author, v_warning, v_uid, now() + interval '7 days');
    v_restricted := true;
  end if;

  -- Crossing 5 red automatically refers the account to the Creator and alerts Creator.
  if coalesce(v_before, 0) < 5 and v_after >= 5 then
    if not exists (select 1 from public.account_referrals where user_id = v_author and status = 'open') then
      insert into public.account_referrals (user_id, reported_by) values (v_author, v_uid);
    end if;
    perform private.notify_creators(
      'An account reached 5 red warnings. Open the Creator panel → Accounts.',
      'account-referral',
      jsonb_build_object('user_id', v_author, 'red_count', v_after, 'href', '/creator')
    );
  end if;

  perform private.log_activity(
    v_uid, 'warn', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('warning_id', v_warning, 'level', v_reason.level, 'reason_label', v_reason.label,
                       'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row,
                       'record_after', private.record_text(v_author), 'restriction_started', v_restricted)
  );

  v_body := format('You received a %s warning: %s. Your record: %s. Repeated warnings lead to restrictions.',
                   v_reason.level, v_reason.label, private.record_text(v_author));
  if v_restricted then
    v_body := v_body || ' Your account is restricted for one week: you can read and download, but not post, upload or comment.';
  end if;
  insert into public.notifications (user_id, body, kind, data)
  values (
    v_author,
    v_body,
    'warning',
    jsonb_build_object('level', v_reason.level, 'reason', p_reason, 'restricted', v_restricted, 'href', '/appeal')
  );
end;
$$;

-- Migration 66: DB-backed Likes (Experience, Buzzora, Files) + search_path hygiene (Dec 20, 2026)
--   1. Create public.likes with unique (user_id, target_type, target_id) and owner-only RLS.
--   2. Add likes_count column on public.experience_posts and public.file_posts with explicit
--      column-level SELECT grants for anon and authenticated (Migration 50 partial-select tables).
--   3. Keep likes_count synced via private.sync_likes_count() trigger (SET search_path = '').
--   4. Fix private.redirector_in(text) missing SET search_path = '' from Migration 64.
-- Fully idempotent; safe to apply multiple times.

create table if not exists public.likes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  target_type text not null check (target_type in ('experience-post', 'file')),
  target_id uuid not null,
  created_at timestamptz not null default now(),
  unique (user_id, target_type, target_id)
);

create index if not exists likes_target_idx on public.likes (target_type, target_id);
create index if not exists likes_user_idx on public.likes (user_id);

alter table public.likes enable row level security;

grant select, insert, delete on public.likes to authenticated;

drop policy if exists "likes readable by owner" on public.likes;
create policy "likes readable by owner"
  on public.likes for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "likes insertable by owner" on public.likes;
create policy "likes insertable by owner"
  on public.likes for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "likes deletable by owner" on public.likes;
create policy "likes deletable by owner"
  on public.likes for delete to authenticated
  using (auth.uid() = user_id);

alter table public.experience_posts
  add column if not exists likes_count integer not null default 0;

alter table public.file_posts
  add column if not exists likes_count integer not null default 0;

grant select (likes_count) on public.experience_posts to anon, authenticated;
grant select (likes_count) on public.file_posts to anon, authenticated;

create or replace function private.sync_likes_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.target_type = 'experience-post' then
      update public.experience_posts
         set likes_count = likes_count + 1
       where id = new.target_id;
    elsif new.target_type = 'file' then
      update public.file_posts
         set likes_count = likes_count + 1
       where id = new.target_id;
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.target_type = 'experience-post' then
      update public.experience_posts
         set likes_count = greatest(0, likes_count - 1)
       where id = old.target_id;
    elsif old.target_type = 'file' then
      update public.file_posts
         set likes_count = greatest(0, likes_count - 1)
       where id = old.target_id;
    end if;
    return old;
  end if;
  return null;
end;
$$;

revoke execute on function private.sync_likes_count() from public, anon, authenticated;

drop trigger if exists likes_sync_count on public.likes;
create trigger likes_sync_count
  after insert or delete on public.likes
  for each row execute function private.sync_likes_count();

-- Fix missing SET search_path = '' on private.redirector_in from Migration 64
alter function private.redirector_in(text) set search_path = '';

-- Migration 68: lock table-level UPDATE grants on file_posts, experience_posts,
-- and comments, and allow authenticated INSERT of id on reports (Dec 20, 2026).
--
-- Why:
--   1. In Postgres, column-level REVOKE UPDATE (body_html, ...) (Migration 55)
--      is a no-op while table-level UPDATE remains granted (Supabase's default
--      grants give authenticated table-level UPDATE on public tables).
--      Explicitly revoking table-level UPDATE from anon, authenticated and
--      re-granting ONLY safe user-editable columns to authenticated prevents
--      any author from modifying protected columns (likes_count, views,
--      upload_status, deleted_at, deleted_by, deleted_reason, body_html,
--      description_html, author_id, is_ai, posted_by, etc.) via PostgREST.
--   2. /api/reports previously used .insert(...).select("id").single(), which
--      failed with RLS 42501 for regular users because public.reports SELECT
--      is strictly staff-only. Granting INSERT (id) on public.reports to
--      authenticated lets /api/reports pass a server-generated UUID id into
--      .insert({ id, ... }) WITHOUT .select("id"), keeping reports SELECT
--      strictly staff-only.
--
-- Safe to run more than once (idempotent REVOKE/GRANT).

revoke update on public.file_posts from anon, authenticated;
grant update (title, description, updated_at, licence)
  on public.file_posts to authenticated;

revoke update on public.experience_posts from anon, authenticated;
grant update (title, body, category, custom_kind)
  on public.experience_posts to authenticated;

revoke update on public.comments from anon, authenticated;
grant update (body, updated_at)
  on public.comments to authenticated;

grant insert (id) on public.reports to authenticated;


-- ==============================================================================
-- Migration 72 (Dec 29, 2026)
-- ==============================================================================
-- Migration 72 (Dec 29, 2026): Backblaze B2 storage, 512 MB everywhere, the Creator-only
-- "AOE Curriculum" switch, and automatic checks for members' own websites.
-- Safe to run more than once. Apply BEFORE deploying the code that uses it.

-- ---------------------------------------------------------------- 1. Storage places
alter table public.file_assets drop constraint if exists file_assets_storage_backend_check;
alter table public.file_assets add constraint file_assets_storage_backend_check
  check (storage_backend in ('r2', 'b2', 'internet-archive'));
alter table public.file_assets drop constraint if exists file_assets_final_backend_check;
alter table public.file_assets add constraint file_assets_final_backend_check
  check (final_backend is null or final_backend in ('r2', 'b2', 'internet-archive'));

-- Code, skills and web apps can be posted (as links only).
alter table public.file_posts drop constraint if exists file_posts_media_type_check;
alter table public.file_posts add constraint file_posts_media_type_check
  check (media_type in ('document', 'image', 'audio', 'video', 'game', 'app', 'webapp', 'code', 'skill', 'other'));

-- ---------------------------------------------------------------- 2. 512 MB for everyone
insert into public.hub_settings (key, value) values ('upload_max_file_bytes', to_jsonb(536870912::bigint))
on conflict (key) do update set value = excluded.value, updated_at = now()
  where jsonb_typeof(public.hub_settings.value) <> 'number' or (public.hub_settings.value)::numeric > 536870912;

update public.member_upload_limits set one_time_max_file_bytes = 536870912, updated_at = now()
  where one_time_max_file_bytes > 536870912;
alter table public.member_upload_limits drop constraint if exists member_upload_limits_one_time_max_file_bytes_check;
alter table public.member_upload_limits add constraint member_upload_limits_one_time_max_file_bytes_check
  check (one_time_max_file_bytes is null or (one_time_max_file_bytes > 0 and one_time_max_file_bytes <= 536870912));

CREATE OR REPLACE FUNCTION public.get_upload_max_file(p_user uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'normal', least(536870912, coalesce((select case when jsonb_typeof(value) = 'number' then (value)::numeric::bigint end from public.hub_settings where key = 'upload_max_file_bytes'), 536870912)),
    'once', (select case when one_time_max_file_bytes is null then null else least(one_time_max_file_bytes, 536870912) end from public.member_upload_limits where user_id = p_user),
    'unlimited', private.has_role(p_user, 'creator')
  );
$function$;

CREATE OR REPLACE FUNCTION public.set_hub_setting(p_key text, p_value jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_key = 'require_2fa_staff' then
    if jsonb_typeof(p_value) <> 'boolean' then raise exception 'That setting is on or off.'; end if;
  elsif p_key = 'upload_daily_files' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 1000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a whole number of files between 0 and 1,000,000.';
    end if;
  elsif p_key = 'upload_daily_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 10000000000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 0 and 10 TB.';
    end if;
  elsif p_key = 'upload_max_file_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 1048576 or (p_value)::numeric > 536870912 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 1 MB and 512 MB.';
    end if;
  else
    raise exception 'Unknown setting.';
  end if;
  insert into public.hub_settings (key, value, updated_by) values (p_key, p_value, auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null,
                               jsonb_build_object('key', p_key, 'value', p_value));
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_member_one_time_max(p_user_id uuid, p_bytes bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'No such member.'; end if;
  if p_bytes is not null and (p_bytes <= 0 or p_bytes > 536870912) then raise exception 'A one-time lift can be at most 512 MB.'; end if;
  insert into public.member_upload_limits (user_id, one_time_max_file_bytes) values (p_user_id, p_bytes)
  on conflict (user_id) do update set one_time_max_file_bytes = excluded.one_time_max_file_bytes, updated_at = now();
  perform private.log_activity(auth.uid(), 'setting-changed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('key', 'one_time_max_file', 'bytes', p_bytes));
end;
$function$;

-- ---------------------------------------------------------------- 3. AOE Curriculum switch
-- No grant on this column to anon or members, so only the server reads it.
alter table public.file_posts add column if not exists aoe_curriculum boolean not null default false;
revoke select (aoe_curriculum), insert (aoe_curriculum), update (aoe_curriculum) on public.file_posts from anon, authenticated;

create or replace function private.guard_aoe_curriculum()
returns trigger language plpgsql set search_path = public as $$
begin
  if (tg_op = 'INSERT' and new.aoe_curriculum)
     or (tg_op = 'UPDATE' and new.aoe_curriculum is distinct from old.aoe_curriculum) then
    if coalesce(current_setting('aoe.curriculum_switch', true), '') <> 'on' then
      raise exception 'Only the Creator can use the AOE Curriculum switch.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_aoe_curriculum() from public, anon, authenticated;
drop trigger if exists file_posts_guard_aoe_curriculum on public.file_posts;
create trigger file_posts_guard_aoe_curriculum before insert or update on public.file_posts
  for each row execute function private.guard_aoe_curriculum();

-- Called with the Creator's own sign-in, right after the post is made and before any file is recorded.
create or replace function public.set_aoe_curriculum(p_post uuid, p_on boolean default true)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Unlock the Creator panel first.' using errcode = '42501';
  end if;
  perform 1 from public.file_posts where id = p_post and author_id = auth.uid() and upload_status = 'uploading' for update;
  if not found then raise exception 'That post cannot be changed now.'; end if;
  if exists (select 1 from public.file_assets where file_post_id = p_post) then
    raise exception 'That post cannot be changed now.';
  end if;
  perform set_config('aoe.curriculum_switch', 'on', true);
  update public.file_posts set aoe_curriculum = coalesce(p_on, false) where id = p_post;
  perform set_config('aoe.curriculum_switch', 'off', true);
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null,
    jsonb_build_object('key', 'aoe_curriculum', 'post_id', p_post, 'on', coalesce(p_on, false)));
  return true;
end $$;
revoke all on function public.set_aoe_curriculum(uuid, boolean) from public, anon;
grant execute on function public.set_aoe_curriculum(uuid, boolean) to authenticated, service_role;

-- Once only: the card files already kept on R2 before this change are AOE Curriculum.
do $$
begin
  if not exists (select 1 from public.hub_settings where key = 'aoe_curriculum_backfill') then
    perform set_config('aoe.curriculum_switch', 'on', true);
    update public.file_posts p set aoe_curriculum = true
     where exists (select 1 from public.file_assets a
                    where a.file_post_id = p.id and a.storage_backend = 'r2' and not a.is_link
                      and (p.section = 'cards' or coalesce(a.original_name, a.storage_path, '') ~* '\.apkg$'));
    perform set_config('aoe.curriculum_switch', 'off', true);
    insert into public.hub_settings (key, value) values ('aoe_curriculum_backfill', 'true'::jsonb);
  end if;
end $$;

-- ---------------------------------------------------------------- 4. B2 budget
create or replace function public.b2_bytes_in_use()
returns bigint language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_server();
  return coalesce((select sum(coalesce(size_bytes, 0)) from public.file_assets
    where (storage_backend = 'b2' and storage_path is not null)
       or (final_backend = 'b2' and scan_status in ('uploading', 'pending'))), 0)::bigint;
end $$;
revoke all on function public.b2_bytes_in_use() from public, anon, authenticated;
grant execute on function public.b2_bytes_in_use() to service_role;
create index if not exists file_assets_b2_idx on public.file_assets (coalesce(storage_backend, final_backend))
  where storage_backend = 'b2' or final_backend = 'b2';

create or replace function public.notify_creators_server(p_body text, p_kind text, p_data jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform private.require_server();
  perform private.notify_creators(left(p_body, 2000), p_kind, p_data);
end $$;
revoke all on function public.notify_creators_server(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.notify_creators_server(text, text, jsonb) to service_role;

-- ---------------------------------------------------------------- 5. Approved sites and shared hosts
insert into public.approved_link_hosts (host, name, active) values ('youtube.com', 'YouTube', true), ('youtu.be', 'YouTube (short links)', true)
on conflict (host) do update set active = true;

create table if not exists private.shared_link_hosts (host text primary key);
alter table private.shared_link_hosts enable row level security;
revoke all on table private.shared_link_hosts from public, anon, authenticated;
insert into private.shared_link_hosts (host) values
  ('r2.dev'), ('pages.dev'), ('workers.dev'), ('trycloudflare.com'), ('vercel.app'), ('now.sh'), ('netlify.app'), ('netlify.com'),
  ('github.io'), ('githubusercontent.com'), ('gitlab.io'), ('bitbucket.io'), ('glitch.me'), ('herokuapp.com'), ('herokussl.com'), ('web.app'),
  ('firebaseapp.com'), ('appspot.com'), ('blogspot.com'), ('run.app'), ('a.run.app'), ('cloudfunctions.net'), ('storage.googleapis.com'), ('amazonaws.com'),
  ('cloudfront.net'), ('amazonaws.cn'), ('amplifyapp.com'), ('elasticbeanstalk.com'), ('awsapprunner.com'), ('on.aws'), ('azurewebsites.net'), ('azurestaticapps.net'),
  ('azureedge.net'), ('windows.net'), ('core.windows.net'), ('blob.core.windows.net'), ('web.core.windows.net'), ('cloudapp.net'), ('cloudapp.azure.com'), ('ondigitalocean.app'),
  ('digitaloceanspaces.com'), ('fly.dev'), ('onrender.com'), ('railway.app'), ('up.railway.app'), ('replit.app'), ('replit.dev'), ('repl.co'),
  ('surge.sh'), ('deno.dev'), ('deno.net'), ('pythonanywhere.com'), ('ngrok.io'), ('ngrok.app'), ('ngrok-free.app'), ('ngrok.dev'),
  ('ngrok-free.dev'), ('loca.lt'), ('duckdns.org'), ('no-ip.org'), ('ddns.net'), ('hopto.org'), ('zapto.org'), ('sytes.net'),
  ('dyndns.org'), ('dynu.net'), ('freeddns.org'), ('dpdns.org'), ('us.kg'), ('eu.org'), ('pp.ua'), ('co.com'),
  ('us.com'), ('uk.com'), ('eu.com'), ('cn.com'), ('de.com'), ('com.de'), ('js.org'), ('carrd.co'),
  ('wixsite.com'), ('wixstudio.io'), ('weebly.com'), ('wordpress.com'), ('webflow.io'), ('framer.app'), ('framer.website'), ('framer.ai'),
  ('notion.site'), ('super.site'), ('hashnode.dev'), ('substack.com'), ('medium.com'), ('gitbook.io'), ('readthedocs.io'), ('neocities.org'),
  ('cargo.site'), ('mystrikingly.com'), ('jimdosite.com'), ('square.site'), ('myshopify.com'), ('bubbleapps.io'), ('lovable.app'), ('lovableproject.com'),
  ('bolt.host'), ('streamlit.app'), ('hf.space'), ('gradio.live'), ('codesandbox.io'), ('csb.app'), ('stackblitz.io'), ('webcontainer.io'),
  ('canva.site'), ('my.canva.site'), ('godaddysites.com'), ('b-cdn.net'), ('fastly.net'), ('akamaized.net'), ('edgekey.net'), ('backblazeb2.com'),
  ('wasabisys.com'), ('linodeobjects.com'), ('supabase.in'), ('on.fleek.co'), ('ipfs.io'), ('dweb.link'), ('codeberg.page'), ('srht.site'),
  ('kinsta.cloud'), ('translate.goog'), ('ngrok.pizza'), ('ply.gg'), ('serveo.net'), ('serveo.app'), ('nip.io'), ('sslip.io'),
  ('xip.io'), ('lvh.me'), ('localtest.me'), ('traefik.me'), ('rbndr.us'), ('1u.ms'), ('co.uk'), ('org.uk'),
  ('ac.uk'), ('gov.uk'), ('me.uk'), ('com.au'), ('net.au'), ('org.au'), ('edu.au'), ('co.nz'),
  ('org.nz'), ('co.jp'), ('ne.jp'), ('or.jp'), ('ac.jp'), ('co.kr'), ('or.kr'), ('com.cn'),
  ('net.cn'), ('org.cn'), ('edu.cn'), ('gov.cn'), ('com.tw'), ('org.tw'), ('edu.tw'), ('idv.tw'),
  ('com.hk'), ('org.hk'), ('edu.hk'), ('com.sg'), ('edu.sg'), ('com.my'), ('com.br'), ('com.mx'),
  ('com.ar'), ('co.in'), ('org.in'), ('co.za'), ('com.tr'), ('com.ru'), ('qc.ca'), ('on.ca'),
  ('bc.ca'), ('mb.ca'), ('ab.ca'), ('cloudflarestorage.com'), ('r2.cloudflarestorage.com')
on conflict (host) do nothing;

-- Same rules as src/lib/links/shared-hosts.ts.
create or replace function private.is_shared_link_host(p_host text)
returns boolean language plpgsql stable set search_path = public as $$
declare
  v text := regexp_replace(rtrim(lower(btrim(coalesce(p_host, ''))), '.'), '^www\.', '');
begin
  if v ~ '^(s3|s3-website|execute-api|compute)([.-][a-z0-9-]+)*\.amazonaws\.com(\.cn)?$'
     or v ~ '^(s3|f[0-9]{3})(\.[a-z0-9-]+)?\.backblazeb2\.com$'
     or v ~ '^[a-z0-9-]+\.r2\.cloudflarestorage\.com$'
     or v ~ '^(co|com|org|net|gov|edu|ac|gob|mil)\.[a-z]{2}$'
     or v ~ '^blogspot\.[a-z.]{2,6}$' then
    return true;
  end if;
  return exists (select 1 from private.shared_link_hosts s where s.host = v or right(s.host, char_length(v) + 1) = '.' || v);
end $$;
revoke all on function private.is_shared_link_host(text) from public, anon, authenticated;

create or replace function private.host_touches_approved(p_host text)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.approved_link_hosts h
    where h.active and (p_host = h.host or right(p_host, char_length(h.host) + 1) = '.' || h.host
                        or right(h.host, char_length(p_host) + 1) = '.' || p_host));
$$;
revoke all on function private.host_touches_approved(text) from public, anon, authenticated;

-- Rows approved before today (github.io, itch.io) stay as they are.
CREATE OR REPLACE FUNCTION public.add_link_host(p_host text, p_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_host text := lower(btrim(coalesce(p_host, '')));
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  v_host := regexp_replace(v_host, '^https?://', '');
  v_host := regexp_replace(v_host, '/.*$', '');
  if v_host !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' or position('.' in v_host) = 0 then raise exception 'Use just the website name, like itch.io.'; end if;
  -- Same address with or without "www.": "www.r2.dev" is still r2.dev.
  if private.is_shared_link_host(v_host)
     and not exists (select 1 from public.approved_link_hosts h where h.host = v_host) then
    raise exception 'Lots of different people have sites under %. Please add just one person''s own address there instead of the whole thing.', v_host;
  end if;
  insert into public.approved_link_hosts (host, name, active) values (v_host, left(btrim(coalesce(nullif(p_name, ''), v_host)), 80), true)
  on conflict (host) do update set name = excluded.name, active = true;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'link_host_added', 'host', v_host));
end;
$function$;

-- ---------------------------------------------------------------- 6. Threat feeds
CREATE OR REPLACE FUNCTION public.sync_blocked_links_feed(p_source text, p_domains text[], p_reason text DEFAULT 'Public phishing/malware blocklist feed'::text)
 RETURNS TABLE(inserted_count integer, removed_count integer, total_source_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_clean text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then
    v_reason := 'Public phishing/malware blocklist feed';
  end if;

  select coalesce(array_agg(distinct d), array[]::text[])
    into v_clean
    from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
    cross join lateral (select private.normalize_link(val) as d) n
   where d is not null
     and char_length(d) between 3 and 253
     and d !~ '\s'
     and d !~ '/'
    and not private.host_touches_approved(d)
    and not private.is_shared_link_host(d)
     and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$';

  -- Guard: never wipe a feed if caller accidentally passed an empty list.
  if coalesce(array_length(v_clean, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links where source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links
   where source = p_source
     and not (pattern = any(v_clean));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source
    from unnest(v_clean) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  select count(*) into v_total from public.blocked_links where source = p_source;
  return query select v_inserted, v_removed, v_total;
end;
$function$;

create or replace function public.sync_blocked_links_feed_entries(p_source text, p_domains text[], p_urls text[], p_reason text default 'Public phishing/malware blocklist feed')
returns table(inserted_count integer, removed_count integer, total_source_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_domains text[];
  v_urls text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_more integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  perform private.require_server();
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then v_reason := 'Public phishing/malware blocklist feed'; end if;

  -- Never a whole approved site (or a domain above one), and never a whole shared host.
  select coalesce(array_agg(distinct d), array[]::text[]) into v_domains
  from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
  cross join lateral (select private.normalize_link(val) as d) n
  where d is not null
    and char_length(d) between 3 and 253
    and d !~ '\s' and d !~ '/'
    and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'
    and not private.host_touches_approved(d)
    and not private.is_shared_link_host(d);

  select coalesce(array_agg(distinct u), array[]::text[]) into v_urls
  from unnest(coalesce(p_urls, array[]::text[])) as raw(val)
  cross join lateral (select private.normalize_link(val) as u) n
  where u is not null
    and char_length(u) between 3 and 300
    and u !~ '\s'
    and u ~ '^[^/]+/.+';

  if coalesce(array_length(v_domains, 1), 0) + coalesce(array_length(v_urls, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links b where b.source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links b
  where b.source = p_source
    and not (b.pattern = any(case when b.kind = 'url' then v_urls else v_domains end));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source from unnest(v_domains) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select u, 'url', v_reason, null, p_source from unnest(v_urls) as u
  on conflict (pattern) do nothing;
  get diagnostics v_more = row_count;

  select count(*) into v_total from public.blocked_links b where b.source = p_source;
  return query select v_inserted + v_more, v_removed, v_total;
end;
$$;
revoke all on function public.sync_blocked_links_feed_entries(text, text[], text[], text) from public, anon, authenticated;
grant execute on function public.sync_blocked_links_feed_entries(text, text[], text[], text) to service_role;

-- Earlier feed rows that shut a whole approved site.
delete from public.blocked_links where source <> 'manual' and kind = 'domain' and private.host_touches_approved(pattern);

-- ---------------------------------------------------------------- 7. Members' own websites
create table if not exists public.member_link_sites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  host text not null check (char_length(host) between 3 and 200 and host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$'),
  status text not null default 'pending' check (status in ('pending', 'active', 'blocked', 'removed')),
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  removed_by uuid references public.profiles (id) on delete set null,
  removed_at timestamptz,
  digested_at timestamptz,
  unique (user_id, host)
);
create index if not exists member_link_sites_removed_by_idx on public.member_link_sites (removed_by) where removed_by is not null;
alter table public.member_link_sites enable row level security;
revoke all on table public.member_link_sites from public, anon, authenticated;
grant select on table public.member_link_sites to authenticated;
grant all on table public.member_link_sites to service_role;
drop policy if exists "members see their own link sites" on public.member_link_sites;
create policy "members see their own link sites" on public.member_link_sites for select to authenticated
  using ((select auth.uid()) = user_id);

alter table public.file_assets add column if not exists member_site_id uuid references public.member_link_sites (id) on delete set null;
alter table public.file_assets add column if not exists link_status text not null default 'ok';
alter table public.file_assets add column if not exists link_hidden_reason text;
alter table public.file_assets add column if not exists link_checked_at timestamptz;
alter table public.file_assets drop constraint if exists file_assets_link_status_check;
alter table public.file_assets add constraint file_assets_link_status_check check (link_status in ('ok', 'pending', 'hidden'));
create index if not exists file_assets_member_site_idx on public.file_assets (member_site_id) where member_site_id is not null;
create index if not exists file_assets_links_idx on public.file_assets (link_checked_at nulls first) where is_link;
grant select (link_status) on public.file_assets to anon, authenticated;

-- Waiting and hidden links are seen only by their author and by reviewers.
drop policy if exists "only cleared links are public" on public.file_assets;
create policy "only cleared links are public" on public.file_assets as restrictive for select to public
  using (
    link_status = 'ok'
    or exists (select 1 from public.file_posts p where p.id = file_assets.file_post_id and p.author_id = (select auth.uid()))
    or private.reviewer_can((select auth.uid()), 'file', 'view')
  );

-- A new stored file: right place, right size, never for link-only kinds.
-- A new member-site link: only by the member that site belongs to.
create or replace function private.guard_file_asset_rules()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_post record;
  v_site public.member_link_sites;
begin
  select author_id, media_type, section, aoe_curriculum into v_post from public.file_posts where id = new.file_post_id;
  if not found then return new; end if;

  if not new.is_link and new.scan_status in ('uploading', 'pending') then
    if v_post.media_type in ('game', 'app', 'webapp', 'code', 'skill') or v_post.section in ('games', 'apps') then
      raise exception 'Games, apps, code and skills are shared as links.' using errcode = 'P0001';
    end if;
    if coalesce(new.size_bytes, 0) > 536870912 then
      raise exception 'This file is over 512 MB. Please share a link instead.' using errcode = 'P0001';
    end if;
    if new.final_backend = 'internet-archive'
       or (new.final_backend = 'r2' and not v_post.aoe_curriculum)
       or (new.final_backend = 'b2' and v_post.aoe_curriculum) then
      raise exception 'That storage place does not fit this post.' using errcode = '42501';
    end if;
  end if;

  if new.is_link then
    if new.member_site_id is not null then
      select * into v_site from public.member_link_sites where id = new.member_site_id;
      if v_site.id is null or v_site.user_id <> v_post.author_id
         or v_site.host <> regexp_replace(lower(coalesce(new.link_host, '')), '^www\.', '')
         or v_site.status not in ('pending', 'active') then
        raise exception 'That website cannot be used here.' using errcode = '42501';
      end if;
      if v_site.status = 'pending' then new.link_status := 'pending'; end if;
      if new.link_status = 'ok' and exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = new.file_post_id and r.status = 'open') then
        new.link_status := 'hidden'; new.link_hidden_reason := 'reported';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_file_asset_rules() from public, anon, authenticated;
drop trigger if exists file_assets_guard_rules on public.file_assets;
create trigger file_assets_guard_rules before insert on public.file_assets
  for each row execute function private.guard_file_asset_rules();

-- May this member use this site? Returns { ok, id?, status?, code? }.
create or replace function public.claim_member_link_site(p_user uuid, p_host text, p_verdict text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_host text := regexp_replace(lower(btrim(coalesce(p_host, ''))), '^www\.', '');
  v_created timestamptz;
  v_site public.member_link_sites;
  v_count integer;
begin
  perform private.require_server();
  if p_verdict not in ('ok', 'pending') then raise exception 'Unknown verdict.'; end if;
  select created_at into v_created from public.profiles where id = p_user;
  if v_created is null or not private.can_participate(p_user) then
    return jsonb_build_object('ok', false, 'code', 'site-not-allowed');
  end if;
  if v_created > now() - interval '7 days' then
    return jsonb_build_object('ok', false, 'code', 'site-too-new');
  end if;
  if v_host !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$' or v_host ~ '(^|\.)xn--' or char_length(v_host) > 200
     or private.is_shared_link_host(v_host) or private.shortener_in(v_host) is not null then
    return jsonb_build_object('ok', false, 'code', 'link-unsafe-host');
  end if;
  if private.blocked_link_in(v_host) is not null then
    return jsonb_build_object('ok', false, 'code', 'link-blocked');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('member_link_sites:' || p_user::text, 0));
  select * into v_site from public.member_link_sites where user_id = p_user and host = v_host for update;
  if found then
    if v_site.status in ('blocked', 'removed') then
      return jsonb_build_object('ok', false, 'code', 'link-blocked');
    end if;
    if p_verdict = 'ok' then
      update public.member_link_sites set status = 'active', checked_at = now() where id = v_site.id returning * into v_site;
    end if;
    return jsonb_build_object('ok', true, 'id', v_site.id, 'status', v_site.status);
  end if;
  select count(*) into v_count from public.member_link_sites where user_id = p_user and status in ('pending', 'active');
  if v_count >= 3 then
    return jsonb_build_object('ok', false, 'code', 'site-limit');
  end if;
  insert into public.member_link_sites (user_id, host, status, checked_at)
  values (p_user, v_host, case when p_verdict = 'ok' then 'active' else 'pending' end, case when p_verdict = 'ok' then now() end)
  returning * into v_site;
  return jsonb_build_object('ok', true, 'id', v_site.id, 'status', v_site.status);
end $$;
revoke all on function public.claim_member_link_site(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_member_link_site(uuid, text, text) to service_role;

-- Status a cleared link should have right now.
create or replace function private.cleared_link_hold(p_post uuid, p_site uuid)
returns boolean language sql stable set search_path = public as $$
  select p_site is not null and exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = p_post and r.status = 'open');
$$;
revoke all on function private.cleared_link_hold(uuid, uuid) from public, anon, authenticated;

-- The server records a re-check of one link: 'ok' or a reason to hide it.
create or replace function public.record_link_check(p_asset uuid, p_result text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_a public.file_assets;
  v_author uuid;
begin
  perform private.require_server();
  select * into v_a from public.file_assets where id = p_asset and is_link for update;
  if not found then return; end if;
  if p_result = 'ok' then
    update public.file_assets set link_checked_at = now() where id = p_asset;
    if v_a.link_status = 'pending' or (v_a.link_status = 'hidden' and v_a.link_hidden_reason in ('blocked', 'dns')) then
      if v_a.member_site_id is not null and not exists (select 1 from public.member_link_sites s where s.id = v_a.member_site_id and s.status = 'active') then
        return;
      end if;
      if private.blocked_link_in(v_a.link_url) is not null then return; end if;
      if private.cleared_link_hold(v_a.file_post_id, v_a.member_site_id) then
        update public.file_assets set link_status = 'hidden', link_hidden_reason = 'reported' where id = p_asset;
      else
        update public.file_assets set link_status = 'ok', link_hidden_reason = null where id = p_asset;
        if v_a.link_status = 'pending' then
          select author_id into v_author from public.file_posts where id = v_a.file_post_id;
          insert into public.notifications (user_id, body, kind, data)
          values (v_author, 'Good news! Your link to ' || coalesce(v_a.link_host, 'that site') || ' passed its safety check and is up now.',
                  'link-check', jsonb_build_object('post_id', v_a.file_post_id, 'asset_id', v_a.id, 'href', '/files/' || v_a.file_post_id));
        end if;
      end if;
    end if;
    return;
  end if;
  if v_a.link_status = 'hidden' and v_a.link_hidden_reason = 'removed' then
    update public.file_assets set link_checked_at = now() where id = p_asset;
    return;
  end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = left(p_result, 40), link_checked_at = now() where id = p_asset;
  if v_a.link_hidden_reason is distinct from left(p_result, 40) then
    select author_id into v_author from public.file_posts where id = v_a.file_post_id;
    insert into public.notifications (user_id, body, kind, data)
    values (v_author, 'Sorry! We tucked away your link to ' || coalesce(v_a.link_host, 'that site') || ' because it did not pass a safety check.',
            'link-check', jsonb_build_object('post_id', v_a.file_post_id, 'asset_id', v_a.id, 'href', '/files/' || v_a.file_post_id));
  end if;
end $$;
revoke all on function public.record_link_check(uuid, text) from public, anon, authenticated;
grant execute on function public.record_link_check(uuid, text) to service_role;

create or replace function public.record_member_site_check(p_site uuid, p_result text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform private.require_server();
  update public.member_link_sites
     set status = case when p_result = 'ok' then 'active' else 'blocked' end, checked_at = now()
   where id = p_site and status <> 'removed';
  if found and p_result <> 'ok' then
    perform public.record_link_check(a.id, 'dns') from public.file_assets a where a.member_site_id = p_site;
  end if;
end $$;
revoke all on function public.record_member_site_check(uuid, text) from public, anon, authenticated;
grant execute on function public.record_member_site_check(uuid, text) to service_role;

-- Which posted links are on the block list right now, in one query.
create or replace function public.blocked_posted_links()
returns table(asset_id uuid, pattern text) language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_server();
  return query
    select a.id, x.hit from public.file_assets a
    cross join lateral (select private.blocked_link_in(a.link_url) as hit) x
    where a.is_link and a.link_url is not null and x.hit is not null;
end $$;
revoke all on function public.blocked_posted_links() from public, anon, authenticated;
grant execute on function public.blocked_posted_links() to service_role;

-- A reported post's member-site links wait out of sight until the report is reviewed.
create or replace function private.hold_links_on_report()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.target_type <> 'file' then return new; end if;
  if new.status = 'open' then
    update public.file_assets set link_status = 'hidden', link_hidden_reason = 'reported'
     where file_post_id = new.target_id and is_link and member_site_id is not null and link_status = 'ok';
  elsif tg_op = 'UPDATE' and old.status = 'open' and not exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = new.target_id and r.status = 'open') then
    update public.file_assets a set link_status = 'ok', link_hidden_reason = null
     where a.file_post_id = new.target_id and a.link_hidden_reason = 'reported'
       and exists (select 1 from public.member_link_sites s where s.id = a.member_site_id and s.status = 'active')
       and private.blocked_link_in(a.link_url) is null;
    -- Anything still held now waits for the next automatic check.
    update public.file_assets set link_status = 'pending', link_hidden_reason = null
     where file_post_id = new.target_id and link_hidden_reason = 'reported';
  end if;
  return new;
end $$;
revoke all on function private.hold_links_on_report() from public, anon, authenticated;
drop trigger if exists reports_hold_links on public.reports;
create trigger reports_hold_links after insert or update of status on public.reports
  for each row execute function private.hold_links_on_report();

-- Watchers and the Creator: see and remove member sites.
create or replace function public.list_member_link_sites()
returns table(id uuid, user_id uuid, member_name text, host text, status text, created_at timestamptz, checked_at timestamptz, links integer, held integer)
language plpgsql security definer set search_path = public as $$
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can see this.' using errcode = '42501'; end if;
  return query
    select s.id, s.user_id, coalesce(nullif(btrim(p.display_name), ''), p.name, ''), s.host, s.status, s.created_at, s.checked_at,
           (select count(*)::integer from public.file_assets a where a.member_site_id = s.id),
           (select count(*)::integer from public.file_assets a where a.member_site_id = s.id and a.link_status = 'hidden')
      from public.member_link_sites s join public.profiles p on p.id = s.user_id
     order by (s.status = 'removed'), s.created_at desc
     limit 300;
end $$;
revoke all on function public.list_member_link_sites() from public, anon;
grant execute on function public.list_member_link_sites() to authenticated, service_role;

create or replace function public.remove_member_link_site(p_site uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_site public.member_link_sites;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can do this.' using errcode = '42501'; end if;
  update public.member_link_sites set status = 'removed', removed_by = auth.uid(), removed_at = now()
   where id = p_site and status <> 'removed' returning * into v_site;
  if not found then return; end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = 'removed' where member_site_id = p_site;
  perform private.log_activity(auth.uid(), 'blocklist-add', null, null, v_site.user_id, null,
    jsonb_build_object('kind', 'member-site', 'host', v_site.host, 'site_id', v_site.id), null);
end $$;
revoke all on function public.remove_member_link_site(uuid) from public, anon;
grant execute on function public.remove_member_link_site(uuid) to authenticated, service_role;

-- A member tidies away one of their own sites (its links go out of sight too).
create or replace function public.drop_my_link_site(p_site uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in required.'; end if;
  perform 1 from public.member_link_sites where id = p_site and user_id = auth.uid() and status in ('pending', 'active') for update;
  if not found then return; end if;
  if exists (select 1 from public.file_assets where member_site_id = p_site and link_hidden_reason = 'reported') then
    raise exception 'This website is being looked at right now. Please try again later.';
  end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = 'removed' where member_site_id = p_site;
  delete from public.member_link_sites where id = p_site;
end $$;
revoke all on function public.drop_my_link_site(uuid) from public, anon;
grant execute on function public.drop_my_link_site(uuid) to authenticated, service_role;

-- Once a day: tell the Creator about new member sites. Returns how many were new.
create or replace function public.send_member_sites_digest()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_list text;
  v_ids uuid[];
begin
  perform private.require_server();
  select coalesce(array_agg(id), '{}'), count(*)::integer,
         string_agg(host || case when status = 'active' then '' else ' (' || status || ')' end, ', ' order by created_at)
    into v_ids, v_n, v_list
    from public.member_link_sites where digested_at is null;
  if v_n = 0 then return 0; end if;
  perform private.notify_creators(
    'New member websites today (' || v_n || '): ' || left(v_list, 1500) || case when char_length(v_list) > 1500 then '...' else '' end,
    'member-sites-digest', jsonb_build_object('count', v_n, 'href', '/creator'));
  update public.member_link_sites set digested_at = now() where id = any(v_ids);
  return v_n;
end $$;
revoke all on function public.send_member_sites_digest() from public, anon, authenticated;
grant execute on function public.send_member_sites_digest() to service_role;

-- ============================================================================
-- 20270101_74_unsuspend_clears_restrictions.sql
-- ============================================================================
-- Owner decision: lifting a suspension also ends the posting restrictions that are still active.
-- Only the active limit ends. Warnings, restrictions and moderation history stay recorded,
-- and warning counts used for escalation are not changed.
-- A trigger covers every unsuspend path: public.lift_suspension, public.set_account_status
-- (Creator panel) and public.undo_activity. It runs in the same transaction.
-- Restoring a deleted account does not change its restrictions.
-- Safe to run twice. Apply only with the owner's yes, after a backup.


create or replace function private.clear_restrictions_on_unsuspend()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.restrictions;
begin
  for r in
    select * from public.restrictions
     where user_id = new.id and lifted_at is null and ends_at > now()
     order by started_at, id
     for update
  loop
    update public.restrictions
       set ends_at = now(),
           lifted_at = now(),
           lifted_reason = 'restriction cleared on unsuspend'
     where id = r.id;

    perform private.log_activity(
      coalesce(auth.uid(), new.account_status_by),
      'restriction-cleared',
      'user', new.id, new.id, null,
      jsonb_build_object(
        'note', 'restriction cleared on unsuspend',
        'restriction_id', r.id,
        'original_ends_at', r.ends_at,
        'ended_at', now()
      )
    );
  end loop;
  return new;
end;
$$;

revoke all on function private.clear_restrictions_on_unsuspend() from public, anon, authenticated;

drop trigger if exists profiles_clear_restrictions_on_unsuspend on public.profiles;
create trigger profiles_clear_restrictions_on_unsuspend
  after update of account_status on public.profiles
  for each row
  when (old.account_status = 'suspended' and new.account_status = 'active')
  execute function private.clear_restrictions_on_unsuspend();

-- ============================================================================
-- 20270101_75_staff_read_moderation_history.sql
-- ============================================================================
-- Owner decision: the Creator, Watchers and Deacons can read an account's moderation record.
-- Read-only RPCs return only moderation fields. They hide who the staff members were and do not
-- expose the Creator's full activity log or private profile data.
-- Existing table grants and RLS policies stay unchanged.
-- Safe to run twice. Apply only with the owner's yes, after a backup.


create or replace function private.can_read_moderation_history()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return false; end if;
  if private.has_role(v_uid, 'creator') then
    return coalesce(private.creator_unlocked(false), false);
  end if;
  if private.has_role(v_uid, 'watcher') or private.has_role(v_uid, 'deacon') then
    if not private.author_is_active(v_uid) then return false; end if;
    if private.setting_true('require_2fa_staff') and not private.is_aal2() then return false; end if;
    return true;
  end if;
  return false;
end;
$$;
revoke all on function private.can_read_moderation_history() from public, anon, authenticated;

create or replace function public.staff_find_moderation_accounts(p_query text default '')
returns table (user_id uuid, user_name text, account_status text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
begin
  if not private.can_read_moderation_history() then
    raise exception 'Not allowed to read moderation records.' using errcode = '42501';
  end if;
  return query
    select p.id, coalesce(nullif(btrim(p.display_name), ''), p.name, '')::text, p.account_status::text
      from public.profiles p
     where (
       v_query <> ''
       and (strpos(lower(coalesce(p.display_name, '')), lower(v_query)) > 0
            or strpos(lower(coalesce(p.name, '')), lower(v_query)) > 0
            or p.id::text = lower(v_query))
     ) or (
       v_query = ''
       and (
         exists (select 1 from public.warnings w where w.user_id = p.id)
         or exists (select 1 from public.restrictions r where r.user_id = p.id)
         or exists (select 1 from public.activity_log l where l.subject_user_id = p.id
                      and l.action in ('warn','restrict','suspend','lift-suspension','restriction-cleared'))
         or exists (select 1 from public.moderation_archive a where a.subject_user_id = p.id
                      and a.source in ('warnings','restrictions','activity_log'))
       )
     )
     order by 2, 1
     limit 50;
end;
$$;

create or replace function public.staff_moderation_history(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not private.can_read_moderation_history() then
    raise exception 'Not allowed to read moderation records.' using errcode = '42501';
  end if;

  with
  w as (
    select to_jsonb(x) as j, false as archived from public.warnings x where x.user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'warnings'
  ),
  r as (
    select to_jsonb(x) as j, false as archived from public.restrictions x where x.user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'restrictions'
  ),
  l as (
    select to_jsonb(x) as j, false as archived from public.activity_log x where x.subject_user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'activity_log'
  ),
  events as (
    select 'warning'::text as kind, 'warning'::text as action, w.j ->> 'created_at' as at,
           jsonb_build_object(
             'level', w.j ->> 'level',
             'reason', coalesce(m.label, w.j ->> 'reason_code'),
             'reason_code', w.j ->> 'reason_code',
             'role', w.j ->> 'issued_role',
             'ended_at', w.j ->> 'undone_at',
             'status', case when w.j ->> 'undone_at' is not null then 'removed' else 'recorded' end,
             'archived', w.archived
           ) as info
      from w left join public.moderation_reasons m on m.code = w.j ->> 'reason_code'
    union all
    select 'restriction', 'restriction', r.j ->> 'started_at',
           jsonb_build_object(
             'ends_at', r.j ->> 'ends_at',
             'ended_at', r.j ->> 'lifted_at',
             'note', r.j ->> 'lifted_reason',
             'status', case when r.j ->> 'lifted_at' is null and (r.j ->> 'ends_at')::timestamptz > now()
                            then 'active' else 'ended' end,
             'archived', r.archived
           )
      from r
    union all
    select 'history', l.j ->> 'action', l.j ->> 'created_at',
           jsonb_build_object(
             'reason', coalesce(m.label, l.j ->> 'reason_code', l.j -> 'details' ->> 'reason_label'),
             'reason_code', l.j ->> 'reason_code',
             'role', l.j ->> 'actor_role',
             'note', l.j -> 'details' ->> 'note',
             'undid_action', l.j -> 'details' ->> 'undid_action',
             'original_ends_at', l.j -> 'details' ->> 'original_ends_at',
             'archived', l.archived
           )
      from l left join public.moderation_reasons m on m.code = l.j ->> 'reason_code'
     where l.j ->> 'action' in (
       'warn','restrict','suspend','lift-suspension','restriction-cleared','remove-warning',
       'report-to-creator','dismiss-referral','appeal-decided','delete-account','restore-account',
       'copyright-strike','copyright-strike-cleared','close-for-infringement'
     )
        or (l.j ->> 'action' = 'undo'
            and l.j -> 'details' ->> 'undid_action' in ('warn','restrict','suspend','delete-account'))
  )
  select jsonb_build_object(
    'warnings', (select to_jsonb(c) from private.warning_counts(p_user_id) c),
    'account_status', (select p.account_status from public.profiles p where p.id = p_user_id),
    'restricted', private.is_restricted(p_user_id),
    'events', coalesce((
      select jsonb_agg(e.info || jsonb_build_object('kind', e.kind, 'action', e.action, 'at', e.at)
                       order by e.at::timestamptz desc nulls last,
                                case e.kind when 'history' then 0 when 'restriction' then 1 else 2 end)
        from events e
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.staff_find_moderation_accounts(text) from public, anon;
revoke all on function public.staff_moderation_history(uuid) from public, anon;
grant execute on function public.staff_find_moderation_accounts(text) to authenticated, service_role;
grant execute on function public.staff_moderation_history(uuid) to authenticated, service_role;

-- ============================================================================
-- 20270101_76_lifted_suspension_notification.sql
-- ============================================================================
-- Update the notification written when a suspension is lifted.
-- Changes only the notification text in the current functions and keeps their permissions.
-- Previously saved notifications stay as they are; the site translates both versions.
-- Safe to run twice. Apply only with the owner's yes, after a backup.


do $migration$
declare
  v_fn text;
  v_oid oid;
  v_def text;
  v_old text := $old$'Your suspension was lifted. You can use your account again.'$old$;
  v_new text := $new$'Your suspension was lifted. You can use your account again. Past warnings stay on your record.'$new$;
begin
  foreach v_fn in array array[
    'public.undo_activity(bigint)',
    'public.set_account_status(uuid,text,text)',
    'public.lift_suspension(uuid,text)'
  ] loop
    v_oid := to_regprocedure(v_fn);
    if v_oid is null then
      raise exception 'Missing function %', v_fn;
    end if;
    v_def := pg_get_functiondef(v_oid);
    if strpos(v_def, v_old) > 0 then
      execute replace(v_def, v_old, v_new);
    elsif strpos(v_def, v_new) = 0 then
      raise exception 'Expected notification text not found in %', v_fn;
    end if;
  end loop;
end;
$migration$;
