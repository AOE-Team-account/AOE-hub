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
