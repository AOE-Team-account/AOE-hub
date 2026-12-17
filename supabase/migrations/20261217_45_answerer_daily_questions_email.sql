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
