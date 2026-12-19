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
