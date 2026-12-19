-- AOEhub database setup, part 4 of 4. Run the parts in order (1, 2, 3 ...). Each part is safe to run again.

-- ============================================================================
-- Migration 34: Watchers handle copyright cases about files and posts
-- ============================================================================

-- Watchers can handle formal copyright cases about FILES and POSTS (owner's choice, Dec 14 2026).
--
-- Before: every takedown case action was Creator-only (private.require_creator_staff).
-- Now a Watcher may also, for a notice whose target is a file or an experience post:
--   see the case queue and the open copyright appeals (takedown_case_queue, list_copyright_appeals),
--   decide the notice (set_takedown_decision), tell the notice sender (record_notice_sender_told),
--   forward a counter-notice, report a court action, restore after a counter-notice, end a counter-notice,
--   and decide a copyright appeal.
-- Still Creator-only:
--   * cases about comments (and anything about accounts),
--   * any case that has an active copyright strike (giving and clearing strikes stays with the Creator,
--     so a restore or an overturned appeal that would clear a strike must be done by the Creator),
--   * strikes themselves, Canadian notices, baseless-notice / notifier-misuse records, blocked emails.
-- The server route checks the signed-in person with public.can_handle_takedown_cases() (Creator panel
-- unlocked, or a Watcher who finished two-step sign-in); the server-only functions then check the role again.
-- The function bodies below are the live ones (read Dec 14 2026) with only the role check changed.
-- Safe to run twice.

-- A Watcher who may act right now: holds the role and, while the hub setting require_2fa_staff is on,
-- finished two-step sign-in (same rule as private.reviewer_can).
create or replace function private.watcher_ready(p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_user is null or not private.has_role(p_user, 'watcher') then return false; end if;
  if private.setting_true('require_2fa_staff') then
    return p_user = auth.uid() and private.is_aal2();
  end if;
  return true;
end;
$$;

-- For the server route: may the signed-in person handle takedown cases?
create or replace function public.can_handle_takedown_cases()
returns boolean
language sql
security definer
set search_path = public
as $$
  select auth.uid() is not null and (private.creator_unlocked(true) or private.watcher_ready(auth.uid()));
$$;
revoke execute on function public.can_handle_takedown_cases() from public, anon;
grant execute on function public.can_handle_takedown_cases() to authenticated;

-- The role check for case actions (called by the server-only functions with the staff id).
create or replace function private.require_takedown_staff(p_staff uuid, p_notice uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text;
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator can do this.' using errcode = '42501';
  end if;
  select target_type into v_type from public.takedown_notices where id = p_notice;
  if v_type is null or v_type not in ('file', 'experience-post') then
    raise exception 'Only the Creator can handle this case.' using errcode = '42501';
  end if;
  if exists (select 1 from public.copyright_strikes where notice_id = p_notice and cleared_at is null) then
    raise exception 'This case has a copyright strike, so only the Creator can handle it.' using errcode = '22023';
  end if;
end;
$$;
revoke execute on function private.require_takedown_staff(uuid, uuid) from public, anon, authenticated;
revoke execute on function private.watcher_ready(uuid) from public, anon;

create or replace function public.takedown_case_queue()
 RETURNS TABLE(notice_id uuid, notice_status text, notice_received_at timestamp with time zone, target_type text, target_id uuid, content_state text, state_changed_at timestamp with time zone, decided_at timestamp with time zone, sender_told_at timestamp with time zone, sender_appeal_ends_at timestamp with time zone, counter_notice_id uuid, counter_notice_status text, counter_notice_received_at timestamp with time zone, restore_earliest_at timestamp with time zone, restore_latest_at timestamp with time zone, sent_to_claimant_at timestamp with time zone, suit_reported_at timestamp with time zone, open_appeals integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every case. A Watcher (after two-step sign-in) sees cases about files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see takedown cases.' using errcode = '42501';
  end if;
  return query
    select n.id, n.status, n.created_at, n.target_type, n.target_id,
           coalesce(s.state, 'live'), s.changed_at, d.decided_at, d.sender_told_at, d.sender_appeal_ends_at,
           c.id, c.status, c.received_at, c.restore_earliest_at, c.restore_latest_at, c.sent_to_claimant_at, c.suit_reported_at,
           (select count(*)::integer from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open')
      from public.takedown_notices n
      left join public.content_states s on s.target_type = n.target_type and s.target_id = n.target_id
      left join public.takedown_notice_decisions d on d.notice_id = n.id
      left join lateral (select * from public.counter_notices c0 where c0.notice_id = n.id
                          order by c0.received_at desc limit 1) c on true
     where (v_all or n.target_type in ('file', 'experience-post'))
       and (n.status = 'open' or c.status in ('received', 'forwarded', 'suit_reported')
        or exists (select 1 from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open'))
     order by coalesce(c.restore_latest_at, n.created_at);
end;
$function$;

create or replace function public.list_copyright_appeals()
 RETURNS TABLE(id uuid, appellant text, subject text, notice_id uuid, strike_id uuid, message text, created_at timestamp with time zone, window_ends_at timestamp with time zone, reply_due_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every appeal. A Watcher sees appeals about notices on files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see copyright appeals.' using errcode = '42501';
  end if;
  return query
    select a.id, a.appellant, a.subject, a.notice_id, a.strike_id, a.message, a.created_at, a.window_ends_at,
           (private.business_day_bounds(private.business_date_after(a.created_at,
              private.int_setting('sla_appeal_reply_business_days', 14, 1, 60)))).ends_at
      from public.copyright_appeals a
     where a.status = 'open'
       and (v_all or exists (select 1 from public.takedown_notices n0
                              where n0.id = a.notice_id and n0.target_type in ('file', 'experience-post')))
     order by a.created_at;
end;
$function$;

create or replace function public.set_takedown_decision(p_staff uuid, p_notice uuid, p_decision text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_n public.takedown_notices%rowtype;
  v_old text;
  v_author uuid;
  v_kind text;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, p_notice);
  if p_decision not in ('under_review', 'removed', 'rejected') then raise exception 'Unknown decision.' using errcode = '22023'; end if;
  select * into v_n from public.takedown_notices where id = p_notice for update;
  if not found then raise exception 'No such notice.' using errcode = '22023'; end if;
  v_kind := case v_n.target_type when 'experience-post' then 'post' else v_n.target_type end;
  v_author := private.item_author(v_kind, v_n.target_id);
  if p_decision = 'under_review' then
    if exists (select 1 from public.content_states where target_type = v_n.target_type and target_id = v_n.target_id and state = 'removed') then
      raise exception 'This item is already removed.' using errcode = '22023';
    end if;
    v_old := private.apply_content_state(v_n.target_type, v_n.target_id, 'under_review', p_notice, p_staff, 'notice_review', p_note);
  elsif p_decision = 'removed' then
    v_old := private.apply_content_state(v_n.target_type, v_n.target_id, 'removed', p_notice, p_staff, 'notice_removed', p_note);
    update public.takedown_notices set status = 'removed' where id = p_notice;
  else
    select state into v_old from public.content_states where target_type = v_n.target_type and target_id = v_n.target_id;
    if v_old in ('under_review', 'removed') then
      perform private.apply_content_state(v_n.target_type, v_n.target_id, 'restored', p_notice, p_staff, 'notice_rejected', p_note);
    end if;
    update public.takedown_notices set status = 'rejected' where id = p_notice;
  end if;
  if p_decision in ('removed', 'rejected') then
    insert into public.takedown_notice_decisions (notice_id, decision, decided_at, decided_by)
    values (p_notice, p_decision, now(), p_staff)
    on conflict (notice_id) do update set decision = excluded.decision, decided_at = now(), decided_by = p_staff,
      sender_told_at = null, sender_appeal_token_hash = null, sender_appeal_ends_at = null;
  end if;
  if p_decision = 'removed' and v_author is not null then
    insert into public.notifications (user_id, body, kind, data)
    values (v_author, 'Something you shared was hidden after a copyright notice. You can send a counter-notice or an appeal.',
            'copyright-removed', jsonb_build_object('notice_id', p_notice, 'target_type', v_n.target_type, 'target_id', v_n.target_id,
              'appeal_until', private.appeal_window_end(now())));
  end if;
  perform private.log_activity(p_staff, 'takedown-' || p_decision, 'user', v_author, v_author, null,
    jsonb_build_object('notice_id', p_notice, 'from_state', coalesce(v_old, 'live')));
  return jsonb_build_object('notice_id', p_notice, 'decision', p_decision, 'previous_state', coalesce(v_old, 'live'));
end;
$function$;

create or replace function public.record_notice_sender_told(p_staff uuid, p_notice uuid, p_token_hash text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_end timestamptz := private.appeal_window_end(now());
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, p_notice);
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'Bad link hash.' using errcode = '22023'; end if;
  update public.takedown_notice_decisions
     set sender_told_at = now(), sender_appeal_token_hash = p_token_hash, sender_appeal_ends_at = v_end
   where notice_id = p_notice;
  if not found then raise exception 'Decide the notice first.' using errcode = '22023'; end if;
  return v_end;
end;
$function$;

create or replace function public.counter_notice_for_forwarding(p_staff uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v jsonb;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  select to_jsonb(c) - 'handled_by' - 'reminded_unsent_at' - 'reminded_open_at' - 'reminded_last_call_at' - 'account_closed_at'
         || jsonb_build_object('claimant_email', n.claimant_email, 'claimant_name', n.claimant_name, 'infringing_url', n.infringing_url)
    into v
    from public.counter_notices c join public.takedown_notices n on n.id = c.notice_id
   where c.id = p_id and c.status in ('received', 'forwarded');
  if v is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  return v;
end;
$function$;

create or replace function public.mark_counter_notice_forwarded(p_staff uuid, p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  update public.counter_notices set status = 'forwarded', sent_to_claimant_at = coalesce(sent_to_claimant_at, now()), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') returning user_id into v_user;
  if v_user is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'Your counter-notice was sent on. The timer to put your item back is running.', 'counter-notice-forwarded',
          jsonb_build_object('counter_notice_id', p_id));
end;
$function$;

create or replace function public.report_counter_notice_suit(p_staff uuid, p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  update public.counter_notices set status = 'suit_reported', suit_reported_at = now(), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') and restored_at is null returning user_id into v_user;
  if v_user is null then raise exception 'This counter-notice is not waiting for its timer.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'The notice sender reported a court action, so your item stays hidden for now.', 'counter-notice-suit',
          jsonb_build_object('counter_notice_id', p_id));
  perform private.log_activity(p_staff, 'counter-notice-suit-reported', 'user', v_user, v_user, null, jsonb_build_object('counter_notice_id', p_id));
end;
$function$;

create or replace function public.restore_after_counter_notice(p_staff uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.counter_notices%rowtype;
  v_cleared boolean;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  select * into c from public.counter_notices where id = p_id for update;
  if not found then raise exception 'No such counter-notice.' using errcode = '22023'; end if;
  if c.status <> 'forwarded' then raise exception 'Only a forwarded counter-notice without a reported court action can lead to a restore.' using errcode = '22023'; end if;
  if now() < c.restore_earliest_at then raise exception 'Too early: the item can be put back from %.', c.restore_earliest_at using errcode = '22023'; end if;
  perform private.apply_content_state(c.target_type, c.target_id, 'restored', c.notice_id, p_staff, 'counter_notice_restore', null);
  update public.counter_notices set status = 'restored', restored_at = now(), ended_at = now(), handled_by = p_staff where id = p_id;
  v_cleared := private.clear_strike_for_notice(p_staff, c.notice_id, 'counter_notice_restore');
  insert into public.notifications (user_id, body, kind, data)
  values (c.user_id, 'Your item is back after your counter-notice.', 'counter-notice-restored', jsonb_build_object('counter_notice_id', p_id));
  return jsonb_build_object('restored', true, 'strike_cleared', v_cleared, 'late', now() > c.restore_latest_at);
end;
$function$;

create or replace function public.end_counter_notice(p_staff uuid, p_id uuid, p_status text, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  if p_status not in ('rejected', 'closed') then raise exception 'Unknown status.' using errcode = '22023'; end if;
  if p_status = 'rejected' and (p_reason is null or p_reason not in ('incomplete', 'not_the_member', 'duplicate', 'other')) then
    raise exception 'Pick a reason.' using errcode = '22023';
  end if;
  update public.counter_notices
     set status = p_status, ended_at = now(), handled_by = p_staff,
         rejected_reason = case when p_status = 'rejected' then p_reason end
   where id = p_id and status in ('received', 'forwarded', 'suit_reported')
         and (p_status = 'closed' or status = 'received')
  returning user_id into v_user;
  if v_user is null then raise exception 'This counter-notice cannot be ended that way now.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, case p_status when 'rejected' then 'Your counter-notice could not be accepted. Check the reason and try again.'
                  else 'Your counter-notice case is closed.' end,
          'counter-notice-' || p_status, jsonb_build_object('counter_notice_id', p_id, 'reason', p_reason));
end;
$function$;

create or replace function public.decide_copyright_appeal(p_staff uuid, p_id uuid, p_outcome text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.copyright_appeals%rowtype;
  n public.takedown_notices%rowtype;
  v_state text;
  v_cleared boolean := false;
  v_restored boolean := false;
  v_removed boolean := false;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select a0.notice_id from public.copyright_appeals a0 where a0.id = p_id));
  if p_outcome not in ('upheld', 'overturned') then raise exception 'Unknown outcome.' using errcode = '22023'; end if;
  select * into a from public.copyright_appeals where id = p_id for update;
  if not found or a.status <> 'open' then raise exception 'No open appeal with that id.' using errcode = '22023'; end if;
  if a.user_id = p_staff then raise exception 'You cannot decide your own appeal.' using errcode = '42501'; end if;
  update public.copyright_appeals set status = p_outcome, decided_at = now(), decided_by = p_staff,
         decision_note = nullif(btrim(coalesce(p_note, '')), '') where id = p_id;
  if p_outcome = 'overturned' then
    select * into n from public.takedown_notices where id = a.notice_id;
    if a.appellant = 'member' then
      if a.strike_id is not null then
        if exists (select 1 from public.copyright_strikes where id = a.strike_id and cleared_at is null) then
          perform public.clear_copyright_strike(p_staff, a.strike_id, 'appeal_overturned');
          v_cleared := true;
        end if;
      elsif a.notice_id is not null then
        v_cleared := private.clear_strike_for_notice(p_staff, a.notice_id, 'appeal_overturned');
      end if;
      if n.id is not null then
        select state into v_state from public.content_states where target_type = n.target_type and target_id = n.target_id;
        if v_state = 'removed' then
          perform private.apply_content_state(n.target_type, n.target_id, 'restored', n.id, p_staff, 'appeal_overturned', p_note);
          v_restored := true;
        end if;
      end if;
    elsif n.id is not null and n.target_id is not null then
      perform private.apply_content_state(n.target_type, n.target_id, 'removed', n.id, p_staff, 'appeal_overturned', p_note);
      update public.takedown_notices set status = 'removed' where id = n.id;
      v_removed := true;
    end if;
  end if;
  if a.user_id is not null then
    insert into public.notifications (user_id, body, kind, data)
    values (a.user_id, 'Your copyright appeal has a decision.', 'copyright-appeal-decided',
            jsonb_build_object('appeal_id', p_id, 'outcome', p_outcome));
  end if;
  return jsonb_build_object('outcome', p_outcome, 'strike_cleared', v_cleared, 'restored', v_restored, 'removed', v_removed,
    'notice_sender_appeal', a.appellant = 'notice_sender');
end;
$function$;



-- ============================================================================
-- Migration 35: Block list for banned files and links
-- ============================================================================

-- Block list for banned files and links (owner's choice, Dec 14 2026).
--
-- Two lists that a Watcher (after two-step sign-in) or the Creator (panel unlocked) can add to and remove from:
--   public.blocked_file_hashes  the SHA-256 fingerprint of a file that must never be uploaded again
--   public.blocked_links        a whole site (kind 'domain', also blocks its sub-sites) or one exact address (kind 'url')
-- Each entry keeps a reason, who added it and when. Nobody writes the tables directly: the functions
-- add_blocklist_entry, remove_blocklist_entry and block_files_of_post do it and write the activity log.
-- Checks:
--   * uploads: the server computes the SHA-256 of every uploaded file (api/upload/complete), saves it in the
--     new column file_assets.sha256, and refuses the file if the fingerprint is on the list;
--   * posts, comments, file pages and file links: a trigger refuses new or changed text that contains a
--     blocked site or address (the message names the block list; the app shows a friendly message).
--     Edits that do not change the text (for example a soft delete) are never refused.
-- Safe to run twice.

-- 1. Tables ---------------------------------------------------------------------------------------------
create table if not exists public.blocked_file_hashes (
  sha256     text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  reason     text not null check (char_length(btrim(reason)) between 3 and 300),
  added_by   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.blocked_links (
  pattern    text primary key check (char_length(pattern) between 3 and 300 and pattern = lower(pattern) and pattern !~ '\s'),
  kind       text not null check (kind in ('domain', 'url')),
  reason     text not null check (char_length(btrim(reason)) between 3 and 300),
  added_by   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.file_assets add column if not exists sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$');
create index if not exists file_assets_sha256_idx on public.file_assets (sha256) where sha256 is not null;

-- 2. Who may manage the lists ------------------------------------------------------------------------------
create or replace function private.can_manage_blocklist()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (private.creator_unlocked(false) or private.watcher_ready(auth.uid()));
$$;
revoke execute on function private.can_manage_blocklist() from public, anon;
grant execute on function private.can_manage_blocklist() to authenticated;

alter table public.blocked_file_hashes enable row level security;
alter table public.blocked_links enable row level security;
revoke all on public.blocked_file_hashes, public.blocked_links from anon, authenticated;
grant select on public.blocked_file_hashes, public.blocked_links to authenticated;
grant all on public.blocked_file_hashes, public.blocked_links to service_role;

drop policy if exists "watchers and the creator read the file block list" on public.blocked_file_hashes;
create policy "watchers and the creator read the file block list" on public.blocked_file_hashes
  for select using (private.can_manage_blocklist());
drop policy if exists "watchers and the creator read the link block list" on public.blocked_links;
create policy "watchers and the creator read the link block list" on public.blocked_links
  for select using (private.can_manage_blocklist());

-- 3. Link helpers ---------------------------------------------------------------------------------------
-- One written form for every address: lower case, no "https://", no "www.", no trailing slash.
create or replace function private.normalize_link(p_text text)
returns text
language sql
immutable
as $$
  select nullif(rtrim(regexp_replace(regexp_replace(lower(btrim(coalesce(p_text, ''))), '^[a-z][a-z0-9+.-]*://', ''), '^www\.', ''), '/'), '');
$$;

-- The first blocked site or address found in a piece of text, or null.
create or replace function private.blocked_link_in(p_text text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_link text;
  v_host text;
  v_hit text;
begin
  if p_text is null or p_text = '' or not exists (select 1 from public.blocked_links) then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_host := split_part(split_part(v_link, '/', 1), ':', 1);
    select b.pattern into v_hit from public.blocked_links b
     where (b.kind = 'domain' and (v_host = b.pattern or right(v_host, char_length(b.pattern) + 1) = '.' || b.pattern))
        or (b.kind = 'url' and (v_link = b.pattern
             or (starts_with(v_link, b.pattern) and substr(v_link, char_length(b.pattern) + 1, 1) in ('/', '?', '#'))))
     limit 1;
    if v_hit is not null then return v_hit; end if;
  end loop;
  return null;
end;
$$;
revoke execute on function private.blocked_link_in(text) from public, anon, authenticated;

-- 4. The trigger on posts, comments, file pages and file links -------------------------------------------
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
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources']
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

drop trigger if exists experience_posts_refuse_blocked_links on public.experience_posts;
create trigger experience_posts_refuse_blocked_links before insert or update on public.experience_posts
  for each row execute function private.refuse_blocked_links();
drop trigger if exists comments_refuse_blocked_links on public.comments;
create trigger comments_refuse_blocked_links before insert or update on public.comments
  for each row execute function private.refuse_blocked_links();
drop trigger if exists file_posts_refuse_blocked_links on public.file_posts;
create trigger file_posts_refuse_blocked_links before insert or update on public.file_posts
  for each row execute function private.refuse_blocked_links();
drop trigger if exists file_assets_refuse_blocked_links on public.file_assets;
create trigger file_assets_refuse_blocked_links before insert or update on public.file_assets
  for each row execute function private.refuse_blocked_links();

-- 5. Managing the lists -------------------------------------------------------------------------------
-- p_kind: 'file' (a SHA-256 fingerprint, 64 letters and digits), 'domain' (a site) or 'url' (one address).
create or replace function public.add_blocklist_entry(p_kind text, p_value text, p_reason text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_value text;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'Write a reason (3 to 300 characters).'; end if;
  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'blocklist-add' and created_at > now() - interval '1 hour') >= 50 then
    raise exception 'Too many block list changes in the last hour. Please wait.';
  end if;
  if p_kind = 'file' then
    v_value := lower(btrim(coalesce(p_value, '')));
    if v_value !~ '^[0-9a-f]{64}$' then raise exception 'A file fingerprint must be 64 letters and digits (SHA-256).'; end if;
    insert into public.blocked_file_hashes (sha256, reason, added_by) values (v_value, v_reason, v_uid)
    on conflict (sha256) do nothing;
  elsif p_kind in ('domain', 'url') then
    v_value := private.normalize_link(p_value);
    if p_kind = 'domain' then v_value := split_part(split_part(coalesce(v_value, ''), '/', 1), ':', 1); end if;
    if v_value is null or char_length(v_value) > 300 or v_value ~ '\s'
       or (p_kind = 'domain' and v_value !~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
       or (p_kind = 'url' and v_value !~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:[/?#]|$)') then
      raise exception 'That does not look like a web address.';
    end if;
    insert into public.blocked_links (pattern, kind, reason, added_by) values (v_value, p_kind, v_reason, v_uid)
    on conflict (pattern) do nothing;
  else
    raise exception 'Unknown block list.';
  end if;
  perform private.log_activity(v_uid, 'blocklist-add', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', v_value, 'reason', v_reason), null);
  return v_value;
end;
$$;

create or replace function public.remove_blocklist_entry(p_kind text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if p_kind = 'file' then
    delete from public.blocked_file_hashes where sha256 = lower(btrim(coalesce(p_value, '')));
  elsif p_kind in ('domain', 'url') then
    delete from public.blocked_links where pattern = p_value and kind = p_kind;
  else
    raise exception 'Unknown block list.';
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'That entry is not on the block list.'; end if;
  perform private.log_activity(v_uid, 'blocklist-remove', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', p_value), null);
end;
$$;

-- Block the fingerprints of every file uploaded with one file page (used from the review panel).
-- Returns how many fingerprints were added. Files uploaded before migration 35 have no fingerprint.
create or replace function public.block_files_of_post(p_post_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'Write a reason (3 to 300 characters).'; end if;
  insert into public.blocked_file_hashes (sha256, reason, added_by)
  select distinct a.sha256, v_reason, v_uid from public.file_assets a
   where a.file_post_id = p_post_id and a.sha256 is not null
  on conflict (sha256) do nothing;
  get diagnostics v_n = row_count;
  perform private.log_activity(v_uid, 'blocklist-add', 'file', p_post_id, private.item_author('file', p_post_id), null,
                               jsonb_build_object('kind', 'file', 'post_id', p_post_id, 'added', v_n, 'reason', v_reason), null);
  return v_n;
end;
$$;

revoke execute on function public.add_blocklist_entry(text, text, text) from public, anon;
revoke execute on function public.remove_blocklist_entry(text, text) from public, anon;
revoke execute on function public.block_files_of_post(uuid, text) from public, anon;
grant execute on function public.add_blocklist_entry(text, text, text) to authenticated;
grant execute on function public.remove_blocklist_entry(text, text) to authenticated;
grant execute on function public.block_files_of_post(uuid, text) to authenticated;

-- For the upload route (server only): the first blocked site or address in a piece of text, or null,
-- so a file page with a blocked link is refused with a clear message before anything is stored.
create or replace function public.blocked_link_check(p_text text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select private.blocked_link_in(p_text);
$$;
revoke execute on function public.blocked_link_check(text) from public, anon, authenticated;
grant execute on function public.blocked_link_check(text) to service_role;


-- ============================================================================
-- Migration 36: Watchers can lift suspensions
-- ============================================================================

-- Watchers can lift suspensions (owner's choice, Dec 14 2026: "Make it that the watcher can also lift a suspension").
--
-- New function public.lift_suspension(p_user_id, p_note). Allowed for a reviewer whose role has the new
-- permission ('user', 'lift'): Watchers and the Creator (Deacons cannot). Same rules as suspend_account:
--   * two-step sign-in for Watchers (private.reviewer_can), an unlocked panel for the Creator,
--   * never on staff accounts (Watcher, Deacon, Creator) and never on yourself,
--   * at most 5 lifts per hour per person,
--   * only an account that is suspended now (not deleted, not active).
-- A Watcher cannot lift a suspension that the Creator put on (the Creator decides those).
-- Everything else in set_account_status (restore a deleted account, delete) stays Creator-only and unchanged.
-- The lift is logged as the undo of the suspension, so the activity log and undo history stay correct.
-- Safe to run twice.

alter table public.reviewer_permissions drop constraint if exists reviewer_permissions_action_check;
alter table public.reviewer_permissions add constraint reviewer_permissions_action_check
  check (action in ('view', 'notice', 'warn', 'delete', 'dismiss', 'suspend', 'lift'));

insert into public.reviewer_permissions (role, kind, action) values
  ('watcher', 'user', 'lift'),
  ('creator', 'user', 'lift')
on conflict do nothing;

create or replace function public.lift_suspension(p_user_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_by uuid;
  v_prior bigint;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'user', 'lift') then raise exception 'You are not allowed to lift suspensions.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if private.is_reviewer(p_user_id) then
    raise exception 'Staff accounts cannot be changed here. Ask the Creator.';
  end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.'; end if;

  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'lift-suspension' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many suspensions lifted in the last hour. Ask the Creator.';
  end if;

  select account_status, account_status_by into v_status, v_by from public.profiles where id = p_user_id for update;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'suspended' then raise exception 'That account is not suspended.'; end if;
  if not private.has_role(v_uid, 'creator') and v_by is not null and private.has_role(v_by, 'creator') then
    raise exception 'The Creator suspended this account, so only the Creator can lift it.';
  end if;

  perform private.apply_account_status(v_uid, p_user_id, 'active', null);

  -- Logged as the undo of the suspension it lifts (like the Creator's lift in set_account_status).
  select l.id into v_prior from public.activity_log l
   where l.target_kind = 'user' and l.target_id = p_user_id and l.action = 'suspend'
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc limit 1;
  perform private.log_activity(v_uid, 'lift-suspension', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('note', v_note), v_prior);

  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, 'Your suspension was lifted. You can use your account again.', 'account-restored',
          jsonb_build_object('from', 'suspended'));
  if not private.has_role(v_uid, 'creator') then
    perform private.notify_creators('A Watcher lifted a suspension. Open the Creator panel → Activity log to see it.',
                                    'suspension-lifted', jsonb_build_object('user_id', p_user_id));
  end if;
end;
$$;
revoke execute on function public.lift_suspension(uuid, text) from public, anon;
grant execute on function public.lift_suspension(uuid, text) to authenticated;


-- ============================================================================
-- Migration 37: Watchers give and remove copyright strikes
-- ============================================================================

-- Watchers can give and remove copyright strikes for normal members (owner's choice, Dec 14 2026).
--
-- Before: add_copyright_strike and clear_copyright_strike were Creator-only, and a Watcher could not act on a
-- takedown case that had an active strike (migration 34).
-- Now a Watcher may:
--   * give a strike (add_copyright_strike) and remove one (clear_copyright_strike, which the case
--     functions also call when a restore or an overturned appeal clears the strike),
--   * see the strike list of a member and the members at the strike limit (staff are left out for a Watcher),
--   * act on takedown cases that have an active strike (the check in require_takedown_staff is gone).
-- Rules for a Watcher: never on staff accounts (Watcher, Deacon, Creator), never on yourself, at most 10 strike
-- changes (given or removed) per hour, every change is logged, and the Creator gets a notification.
-- Still Creator-only: closing an account for infringement (close_account_for_infringement) and strikes of staff.
-- The server route checks the signed-in person (can_handle_takedown_cases from migration 34) and the
-- database functions check the role again. Function bodies are the live ones (read Dec 14 2026) with only
-- the role check changed. Needs migration 34 (watcher_ready, can_handle_takedown_cases). Safe to run twice.

create or replace function private.require_strike_staff(p_staff uuid, p_user uuid, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  if p_user is null or p_user = p_staff then raise exception 'Choose another member.' using errcode = '22023'; end if;
  if private.is_reviewer(p_user) then
    raise exception 'Only the Creator can change the strikes of a staff account.' using errcode = '42501';
  end if;
  if (select count(*) from public.activity_log
       where actor_id = p_staff and action in ('copyright-strike', 'copyright-strike-cleared')
         and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'Too many strike changes in the last hour. Ask the Creator.' using errcode = '22023';
  end if;
end;
$$;
revoke execute on function private.require_strike_staff(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.add_copyright_strike(p_staff uuid, p_user uuid, p_notice_id uuid, p_target_type text, p_target_id uuid, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_new boolean := false;
  v_count integer;
  v_limit integer := private.int_setting('copyright_strike_limit', 3, 1, 100);
begin
  perform private.require_server();
  perform private.require_strike_staff(p_staff, p_user, 'copyright-strike');
  if p_user is null or p_user = p_staff then raise exception 'Choose another member.' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles where id = p_user and account_status <> 'deleted') then
    raise exception 'No open account.' using errcode = '22023';
  end if;
  if p_notice_id is not null and not exists (select 1 from public.takedown_notices where id = p_notice_id) then
    raise exception 'Unknown notice.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('strike:' || p_user::text, 0));
  if p_notice_id is not null then
    select id into v_id from public.copyright_strikes where notice_id = p_notice_id;
    if v_id is not null and (select user_id from public.copyright_strikes where id = v_id) <> p_user then
      raise exception 'That notice already gave a strike to another member.' using errcode = '22023';
    end if;
  end if;
  if v_id is null then
    insert into public.copyright_strikes (user_id, notice_id, target_type, target_id, staff_note, created_by)
    values (p_user, p_notice_id, p_target_type, p_target_id, nullif(left(trim(coalesce(p_note, '')), 1000), ''), p_staff)
    returning id into v_id;
    v_new := true;
    perform private.log_activity(p_staff, 'copyright-strike', 'user', p_user, p_user, null,
      jsonb_build_object('strike_id', v_id, 'notice_id', p_notice_id));
  end if;
  v_count := private.active_strike_count(p_user);
  if v_new and not private.has_role(p_staff, 'creator') then
    perform private.notify_creators('A Watcher gave a member a copyright strike. Open the Creator panel → Activity log to see it.',
      'copyright-strike-by-watcher', jsonb_build_object('user_id', p_user, 'strike_id', v_id, 'active_strikes', v_count));
  end if;
  if v_new and v_count >= v_limit then
    perform private.notify_creators('A member reached the copyright strike limit. Open the Creator panel to review the account.',
      'copyright-strike-limit', jsonb_build_object('user_id', p_user, 'active_strikes', v_count));
  end if;
  return jsonb_build_object('strike_id', v_id, 'new', v_new, 'active_strikes', v_count, 'strike_limit', v_limit, 'limit_reached', v_count >= v_limit);
end;
$function$;

create or replace function public.clear_copyright_strike(p_staff uuid, p_strike_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  if p_reason is null or p_reason not in ('counter_notice_restore', 'appeal_overturned', 'notice_withdrawn', 'staff_error') then
    raise exception 'Unknown reason.' using errcode = '22023';
  end if;
  select user_id into v_user from public.copyright_strikes where id = p_strike_id and cleared_at is null;
  if v_user is null then raise exception 'No such strike, or it is already cleared.' using errcode = '22023'; end if;
  perform private.require_strike_staff(p_staff, v_user, 'copyright-strike-cleared');
  update public.copyright_strikes set cleared_at = now(), cleared_by = p_staff, cleared_reason = p_reason
   where id = p_strike_id and cleared_at is null
  returning user_id into v_user;
  if v_user is null then raise exception 'No such strike, or it is already cleared.' using errcode = '22023'; end if;
  perform private.log_activity(p_staff, 'copyright-strike-cleared', 'user', v_user, v_user, null,
    jsonb_build_object('strike_id', p_strike_id, 'reason', p_reason));
  if not private.has_role(p_staff, 'creator') then
    perform private.notify_creators('A Watcher removed a copyright strike. Open the Creator panel → Activity log to see it.',
      'copyright-strike-cleared-by-watcher', jsonb_build_object('user_id', v_user, 'strike_id', p_strike_id, 'reason', p_reason));
  end if;
end;
$function$;

create or replace function public.list_copyright_strikes(p_user uuid)
 RETURNS SETOF copyright_strikes
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- The Creator sees any member. A Watcher (after two-step sign-in) sees members who are not staff.
  if auth.uid() is null or not (private.creator_unlocked(true)
       or (private.watcher_ready(auth.uid()) and not private.is_reviewer(p_user))) then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  return query select * from public.copyright_strikes where user_id = p_user order by created_at desc;
end;
$function$;

create or replace function public.copyright_strike_queue()
 RETURNS TABLE(user_id uuid, name text, active_strikes integer, strike_limit integer, last_strike_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every member at the limit. A Watcher (after two-step sign-in) sees the ones who are not staff.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  return query
  select p.id, coalesce(nullif(p.display_name, ''), p.name), private.active_strike_count(p.id),
         private.int_setting('copyright_strike_limit', 3, 1, 100),
         (select max(s.created_at) from public.copyright_strikes s where s.user_id = p.id)
    from public.profiles p
   where p.account_status <> 'deleted'
     and (v_all or not private.is_reviewer(p.id))
     and private.active_strike_count(p.id) >= private.int_setting('copyright_strike_limit', 3, 1, 100)
   order by 5 desc;
end;
$function$;

-- Case actions no longer stop at a strike (strikes can now be handled by a Watcher too).
create or replace function private.require_takedown_staff(p_staff uuid, p_notice uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text;
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator can do this.' using errcode = '42501';
  end if;
  select target_type into v_type from public.takedown_notices where id = p_notice;
  if v_type is null or v_type not in ('file', 'experience-post') then
    raise exception 'Only the Creator can handle this case.' using errcode = '42501';
  end if;
end;
$$;


-- ============================================================================
-- Migration 38: Watchers handle comment cases and lift Creator suspensions
-- ============================================================================

-- Watchers: copyright cases about comments, and lifting suspensions the Creator put on (owner's choice, Dec 14 2026).
--
-- 1. Takedown cases: a Watcher may now also handle cases about COMMENTS (before: files and posts only).
--    private.require_takedown_staff, takedown_case_queue and list_copyright_appeals are the migration 34/37
--    versions with the "files and posts only" test relaxed to "the notice points at an item". A notice that
--    points nowhere (no target) is still the Creator's alone.
-- 2. lift_suspension: a Watcher may also lift a suspension that the Creator put on. Still never on staff or
--    yourself, at most 5 lifts per hour, logged as the undo of the suspension, and the Creator is told.
-- Needs migrations 34, 36 and 37. Safe to run twice.

create or replace function private.require_takedown_staff(p_staff uuid, p_notice uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text;
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator can do this.' using errcode = '42501';
  end if;
  select target_type into v_type from public.takedown_notices where id = p_notice;
  if v_type is null then
    raise exception 'Only the Creator can handle this case.' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.takedown_case_queue()
 RETURNS TABLE(notice_id uuid, notice_status text, notice_received_at timestamp with time zone, target_type text, target_id uuid, content_state text, state_changed_at timestamp with time zone, decided_at timestamp with time zone, sender_told_at timestamp with time zone, sender_appeal_ends_at timestamp with time zone, counter_notice_id uuid, counter_notice_status text, counter_notice_received_at timestamp with time zone, restore_earliest_at timestamp with time zone, restore_latest_at timestamp with time zone, sent_to_claimant_at timestamp with time zone, suit_reported_at timestamp with time zone, open_appeals integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every case. A Watcher (after two-step sign-in) sees cases about files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see takedown cases.' using errcode = '42501';
  end if;
  return query
    select n.id, n.status, n.created_at, n.target_type, n.target_id,
           coalesce(s.state, 'live'), s.changed_at, d.decided_at, d.sender_told_at, d.sender_appeal_ends_at,
           c.id, c.status, c.received_at, c.restore_earliest_at, c.restore_latest_at, c.sent_to_claimant_at, c.suit_reported_at,
           (select count(*)::integer from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open')
      from public.takedown_notices n
      left join public.content_states s on s.target_type = n.target_type and s.target_id = n.target_id
      left join public.takedown_notice_decisions d on d.notice_id = n.id
      left join lateral (select * from public.counter_notices c0 where c0.notice_id = n.id
                          order by c0.received_at desc limit 1) c on true
     where (v_all or n.target_type is not null)
       and (n.status = 'open' or c.status in ('received', 'forwarded', 'suit_reported')
        or exists (select 1 from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open'))
     order by coalesce(c.restore_latest_at, n.created_at);
end;
$function$;

create or replace function public.list_copyright_appeals()
 RETURNS TABLE(id uuid, appellant text, subject text, notice_id uuid, strike_id uuid, message text, created_at timestamp with time zone, window_ends_at timestamp with time zone, reply_due_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every appeal. A Watcher sees appeals about notices on files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see copyright appeals.' using errcode = '42501';
  end if;
  return query
    select a.id, a.appellant, a.subject, a.notice_id, a.strike_id, a.message, a.created_at, a.window_ends_at,
           (private.business_day_bounds(private.business_date_after(a.created_at,
              private.int_setting('sla_appeal_reply_business_days', 14, 1, 60)))).ends_at
      from public.copyright_appeals a
     where a.status = 'open'
       and (v_all or exists (select 1 from public.takedown_notices n0
                              where n0.id = a.notice_id and n0.target_type is not null))
     order by a.created_at;
end;
$function$;

create or replace function public.lift_suspension(p_user_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_prior bigint;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'user', 'lift') then raise exception 'You are not allowed to lift suspensions.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if private.is_reviewer(p_user_id) then
    raise exception 'Staff accounts cannot be changed here. Ask the Creator.';
  end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.'; end if;

  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'lift-suspension' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many suspensions lifted in the last hour. Ask the Creator.';
  end if;

  select account_status into v_status from public.profiles where id = p_user_id for update;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'suspended' then raise exception 'That account is not suspended.'; end if;

  perform private.apply_account_status(v_uid, p_user_id, 'active', null);

  -- Logged as the undo of the suspension it lifts (like the Creator's lift in set_account_status).
  select l.id into v_prior from public.activity_log l
   where l.target_kind = 'user' and l.target_id = p_user_id and l.action = 'suspend'
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc limit 1;
  perform private.log_activity(v_uid, 'lift-suspension', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('note', v_note), v_prior);

  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, 'Your suspension was lifted. You can use your account again.', 'account-restored',
          jsonb_build_object('from', 'suspended'));
  if not private.has_role(v_uid, 'creator') then
    perform private.notify_creators('A Watcher lifted a suspension. Open the Creator panel → Activity log to see it. You can suspend the account again there.',
                                    'suspension-lifted', jsonb_build_object('user_id', p_user_id));
  end if;
end;
$$;


-- ============================================================================
-- Migration 40: Answerer and Verified pins
-- ============================================================================

-- Answerer and Verified pins (Carita via Robin, 14 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of this branch
-- (pin tick-box on the new post and new file pages, the pins card on the profile, the pinned area on the boards).
-- Safe to run more than once. Mirrors nothing in supabase/schema.sql yet: append this file there when the branch is merged.
--  * Before: only Verified members could pin, ONE post and ONE file (table verified_pins, key user + board).
--  * Now: Answerers AND Verified members can pin their own posts and files, up to the cap below IN TOTAL
--    (setting member_pins_max in hub_settings, default 3, between 1 and 10). Key is user + board + item.
--  * Unpin: members unpin their own pins; the Creator (unlocked) can unpin anyone's pin.
--  * When someone loses their LAST badge role (Answerer or Verified), all their pins are removed.
--  * RLS is unchanged: everyone can read the pins; nobody can write them except through these functions.

alter table public.verified_pins drop constraint if exists verified_pins_pkey;
alter table public.verified_pins add constraint verified_pins_pkey primary key (user_id, board, item_id);
create index if not exists verified_pins_board_pinned_at_idx on public.verified_pins (board, pinned_at desc);

create or replace function public.pin_my_item(p_board text, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_max integer := private.int_setting('member_pins_max', 3, 1, 10);
begin
  if v_uid is null or not (private.has_role(v_uid, 'verified') or private.has_role(v_uid, 'answerer')) then
    raise exception 'Only Answerers and Verified members can pin here.';
  end if;
  if p_board not in ('file', 'post') then raise exception 'Unknown board.'; end if;
  if private.item_author(p_board, p_item_id) is distinct from v_uid then raise exception 'You can only pin your own items.'; end if;
  if (p_board = 'file' and not exists (select 1 from public.file_posts where id = p_item_id and deleted_at is null))
     or (p_board = 'post' and not exists (select 1 from public.experience_posts where id = p_item_id and deleted_at is null and board = 'experience')) then
    raise exception 'That item is not available.';
  end if;
  if exists (select 1 from public.item_notices where item_kind = p_board and item_id = p_item_id) then
    raise exception 'An item with a notice cannot be pinned.';
  end if;
  if exists (select 1 from public.warnings where item_kind = p_board and item_id = p_item_id and undone_at is null) then
    raise exception 'An item that received a warning cannot be pinned.';
  end if;

  -- One pin at a time per person (two quick taps cannot get past the cap).
  perform pg_advisory_xact_lock(hashtext('verified_pins:' || v_uid::text));
  if exists (select 1 from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id) then
    return;  -- already pinned: nothing to do
  end if;
  if (select count(*) from public.verified_pins where user_id = v_uid) >= v_max then
    raise exception 'You can pin up to % items. Unpin one first.', v_max;
  end if;
  insert into public.verified_pins (user_id, board, item_id) values (v_uid, p_board, p_item_id);
end;
$$;

-- p_item_id null = remove all of the caller's own pins on that board (the old one-argument behaviour).
-- The Creator (unlocked) can remove anyone's pin on a given item.
drop function if exists public.unpin_my_item(text);
create or replace function public.unpin_my_item(p_board text, p_item_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  if p_item_id is null then
    delete from public.verified_pins where user_id = v_uid and board = p_board;
  elsif private.creator_unlocked(true) then
    delete from public.verified_pins where board = p_board and item_id = p_item_id;
  else
    delete from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id;
  end if;
end;
$$;

revoke execute on function public.pin_my_item(text, uuid) from public, anon;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.pin_my_item(text, uuid) to authenticated;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;

-- Losing the last badge role (Answerer or Verified) removes every pin the person had.
create or replace function private.clear_pins_when_badge_lost()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.user_roles where user_id = old.user_id and role in ('answerer', 'verified')) then
    delete from public.verified_pins where user_id = old.user_id;
  end if;
  return old;
end;
$$;
revoke execute on function private.clear_pins_when_badge_lost() from public, anon, authenticated;

drop trigger if exists user_roles_clear_pins on public.user_roles;
create trigger user_roles_clear_pins after delete on public.user_roles
  for each row when (old.role in ('answerer', 'verified')) execute function private.clear_pins_when_badge_lost();

-- The Creator's "take a role away" used to delete the person's pins whenever the Verified role was removed,
-- even if they were still an Answerer. Replaced: same function, only that deletion is removed; pins now
-- clear only when the person has lost BOTH badge roles (trigger above).
create or replace function public.revoke_role(p_user_id uuid, p_role text)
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
    raise exception 'Only the Creator can take roles away.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be removed here.'; end if;

  delete from public.user_roles where user_id = p_user_id and role = p_role;
  get diagnostics v_n = row_count;
  if v_n = 0 then return; end if;

  -- (Changed in migration 40: pins are NOT cleared here. The trigger user_roles_clear_pins clears them
  --  only when the person no longer holds either the Answerer or the Verified badge.)
  -- Their answers stop feeding the AI at once; if they still hold the other
  -- badge role, the next index run puts them back.
  if p_role in ('answerer', 'verified') then
    perform private.drop_kb_answers_by(p_user_id);
  end if;
  perform private.log_activity(v_uid, 'role-revoked', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, format('The Creator has removed your %s role. Your account stays as it is.', v_def.label),
          'role-revoked', jsonb_build_object('role', p_role));
end;
$$;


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
