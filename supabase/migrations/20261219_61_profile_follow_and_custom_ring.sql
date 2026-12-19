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
