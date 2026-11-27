-- AOEhub database setup, part 2 of 4. Run the parts in order (1, 2, 3 ...). Each part is safe to run again.

-- ============================================================================
-- Phase 5 — RAG AI
-- ============================================================================

-- Vault: Supabase's built-in encrypted secret storage. Member-supplied AI
-- API keys live here, never in a plain column (see set_my_ai_key below).
create extension if not exists supabase_vault;

-- ---- Keep the knowledge base in step with the boards ----------------------

-- When a post is deleted (by its author, a reviewer, or a cascade from a
-- banned/deleted account) its knowledge-base copy must disappear with it, so
-- the AI can never quote content that has been removed. kb_documents has no
-- client policies, hence SECURITY DEFINER.
create or replace function public.remove_kb_document_for_deleted_post()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents
   where source_id = old.id
     and source_type = case tg_table_name when 'file_posts' then 'file-post' else 'experience-post' end;
  return old;
end;
$$;

drop trigger if exists file_posts_remove_kb on public.file_posts;
create trigger file_posts_remove_kb after delete on public.file_posts
  for each row execute function public.remove_kb_document_for_deleted_post();

drop trigger if exists experience_posts_remove_kb on public.experience_posts;
create trigger experience_posts_remove_kb after delete on public.experience_posts
  for each row execute function public.remove_kb_document_for_deleted_post();

-- ---- Similarity search -----------------------------------------------------

-- Only chunks made by the CURRENT embedding model are searchable (vectors
-- from different models aren't comparable). Callable by the server with the
-- service role only — the chat route is the sole caller.
create or replace function public.match_kb_chunks(
  query_embedding vector(768),
  match_count integer,
  p_model text
)
returns table (
  chunk_id uuid,
  document_id uuid,
  source_type text,
  source_id uuid,
  title text,
  content text,
  similarity double precision
)
language sql
stable
set search_path = public
as $$
  select c.id, c.document_id, d.source_type, d.source_id, d.title, c.content,
         1 - (c.embedding <=> query_embedding) as similarity
  from public.kb_chunks c
  join public.kb_documents d on d.id = c.document_id
  where c.embedding_model = p_model and c.embedding is not null
    -- Never a passage whose post or comment was trashed, or whose author is no longer
    -- active, even before the next index run removes it (AOE-SEC-08).
    and case d.source_type
      when 'file-post' then exists (select 1 from public.file_posts f
                                     where f.id = d.source_id and f.deleted_at is null and private.author_is_active(f.author_id))
      when 'experience-post' then exists (select 1 from public.experience_posts e
                                     where e.id = d.source_id and e.deleted_at is null and private.author_is_active(e.author_id))
      when 'community-answer' then exists (select 1 from public.comments cm
                                     where cm.id = d.source_id and cm.deleted_at is null and private.author_is_active(cm.author_id))
      else true
    end
  order by c.embedding <=> query_embedding
  limit least(greatest(match_count, 1), 20);
$$;

revoke execute on function public.match_kb_chunks(vector, integer, text) from public, anon, authenticated;
grant execute on function public.match_kb_chunks(vector, integer, text) to service_role;

-- ---- Free-AI-key help (editable data; the steps change often) --------------
-- One row per service we point members to, per region. The Creator edits the
-- text in the Hub tab; nothing here is hard-coded in the app. Seeded once
-- ("do nothing" on conflict), so re-running this file never undoes an edit.
-- Steps for Alibaba, Zhipu and SiliconFlow follow their own documentation as
-- read on 2026-10-16; Google's and Groq's come from Google's general key
-- instructions and third-party guides and must be re-checked before launch.
create table if not exists public.ai_key_help (
  provider_id text primary key,
  region text not null check (region in ('china', 'world')),
  title text not null,
  steps text[] not null default '{}',
  note text,
  link_url text,
  sort_order integer not null default 0,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.ai_key_help (provider_id, region, title, steps, note, link_url, sort_order) values
  ('qwen-cn', 'china', 'Qwen (Alibaba Cloud Model Studio, mainland China)',
   array['Open Alibaba Cloud Model Studio (also called Bailian) and sign up or log in.',
         'Turn on Model Studio and agree to its terms. New accounts may get a free starting amount; check the console.',
         'Open the API Key page, choose your region in the top-right corner, and press Create API Key. A key only works in the region it was made in: if you chose mainland China pick "Qwen (mainland China)" here, if you chose the international region pick "Qwen (international)".',
         'Copy the key straight away (it cannot be shown again) and paste it in the box here.'],
   'The free starting amount lasts a limited time. When it runs out the service asks you to verify your identity and add funds before it continues.',
   'https://bailian.console.aliyun.com/', 10),
  ('qwen-intl', 'china', 'Qwen (Alibaba Cloud Model Studio, international / Singapore)',
   array['Open Alibaba Cloud (alibabacloud.com), press Sign Up at the top right (or Log In), register with your email and follow the verification steps, then sign in.',
         'Open your Account Information page and fill in what it asks for.',
         'Open Alibaba Cloud Model Studio and, in the top-right corner, make sure the region says Singapore. Do not choose Beijing or Virginia: the free quota only applies to Singapore.',
         'If a service agreement appears, read it, tick the box and accept it. Your free quota is added automatically; you do not need to buy or claim anything.',
         'Open the API Key page and press Create API Key. Choose Default Workspace, type a description such as "My Qwen key", set Permissions to All, and press OK.',
         'Press Copy in the success window and save the key somewhere private before you close it: it cannot be shown in full again. It looks like sk-ws-… (the window also shows an API Host address; the hub already knows the right one).',
         'Before you use the key, open Free Quota settings, stay on the Free Quota tab, press "Free Quota Only Batch Operation", choose Batch Enable, press "Enable for All Models" and confirm. This makes the models stop answering when the free quota runs out instead of charging you. It can take a little while to apply.',
         'Back here, pick "Qwen (international)" and paste the key in the box.'],
   'Written from Clara''s instructions (2026-10-17). Turn on "Free Quota Only" before using the key, otherwise usage after the free quota can be charged. Pick "Qwen (international)" here, because this key was made in the Singapore region.',
   'https://modelstudio.console.alibabacloud.com/ap-southeast-1', 11),
  ('zhipu', 'china', 'Zhipu GLM (bigmodel.cn)',
   array['Open open.bigmodel.cn and press register / log in.',
         'After logging in, open your personal center and the API Keys page.',
         'Create a new API key.',
         'Copy it and paste it in the box here.'],
   'Check Zhipu''s model page for which models are free and what the limits are; they change.',
   'https://open.bigmodel.cn/', 20),
  ('siliconflow', 'china', 'SiliconFlow',
   array['Open SiliconFlow and sign in with your phone number or email.',
         'In the console open the API keys page and press the new-key button.',
         'Copy the key and paste it in the box here.'],
   'Check SiliconFlow''s model list for which models are free and whether new accounts get credit.',
   'https://cloud.siliconflow.cn/', 30),
  ('google', 'world', 'Google AI Studio',
   array['Search "aistudio.google.com", open Google AI Studio and sign in with the Google account you want to use.',
         'On the left side, near the bottom just above your profile, there are four small buttons. Press the fourth one, the one with a key picture. It opens the API keys area.',
         'If you are signed in, a key may already have been made for you. Press "Copy API key" and paste it in the box here.',
         'Or make your own: press "Create API key" at the top right, give it a name, choose a project, press create, then copy it and paste it in the box here.'],
   'Written from Clara''s own walk-through on a Mac with Chrome (2026-10-17); other browsers may look a little different. Google AI Studio is not available in some places, including mainland China. The free plan has daily limits, and Google may use what you send it on the free plan, so avoid sharing private details.',
   'https://aistudio.google.com/apikey', 10),
  ('groq', 'world', 'Groq (GroqCloud)',
   array['Search "console.groq.com" (or "groq free api key" and open "API keys - GroqCloud") and sign in with your email.',
         'At the top right you will see your profile, Settings, Docs, Dashboard, API keys and Playground. Press "API keys".',
         'Press "Create API key" at the top right and give it a name. You can also set when it expires: never, or any date that suits you.',
         'A short Cloudflare check runs, then the create button appears. Press it, and the key is shown.',
         'Copy the key straight away and save it somewhere: it is shown only once. Paste it in the box here.'],
   'Written from Clara''s own walk-through on a Mac with Chrome (2026-10-17). The free plan has daily limits, so heavy use can run out.',
   'https://console.groq.com/keys', 20)
on conflict (provider_id) do nothing;

alter table public.ai_key_help enable row level security;
drop policy if exists "key help is public" on public.ai_key_help;
create policy "key help is public" on public.ai_key_help for select using (active);

-- Creator only: edit one entry (steps, note, on/off).
create or replace function public.set_ai_key_help(p_provider_id text, p_steps text[], p_note text, p_active boolean)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_steps is null or array_length(p_steps, 1) is null or array_length(p_steps, 1) > 12 then raise exception 'Give between 1 and 12 steps.'; end if;
  update public.ai_key_help
     set steps = p_steps, note = nullif(btrim(coalesce(p_note, '')), ''), active = coalesce(p_active, active), updated_at = now()
   where provider_id = p_provider_id;
  if not found then raise exception 'Unknown service.'; end if;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'ai_key_help:' || p_provider_id));
end;
$$;

-- Creator only: read every entry including switched-off ones.
create or replace function public.list_ai_key_help()
returns setof public.ai_key_help
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  return query select * from public.ai_key_help order by region, sort_order;
end;
$$;

-- ---- Which embedding model has indexed which document -----------------------
-- A model name, not a single flag, so two models can be maintained side by
-- side while the library is re-embedded ("re-embed, verify, cut over, clean
-- up" — never an instant swap). Chunks carry the model that made them;
-- the live model is chosen in hub_settings (embedding_model_live) and only
-- chunks from it are searched. A document with a row here for a model has
-- EVERY chunk embedded for that model.
create table if not exists public.kb_document_models (
  document_id uuid not null references public.kb_documents (id) on delete cascade,
  model text not null,
  completed_at timestamptz not null default now(),
  primary key (document_id, model)
);
alter table public.kb_document_models enable row level security;

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kb_documents' and column_name = 'indexed_model') then
    execute 'insert into public.kb_document_models (document_id, model) select id, indexed_model from public.kb_documents where indexed_model is not null on conflict do nothing';
    execute 'alter table public.kb_documents drop column indexed_model';
  end if;
end $$;

create or replace function public.kb_pending_documents(p_model text, p_limit integer default 1)
returns table (id uuid, title text, content text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  select d.id, d.title, d.content
    from public.kb_documents d
   where not exists (select 1 from public.kb_document_models m where m.document_id = d.id and m.model = p_model)
   order by d.created_at, d.id
   limit greatest(p_limit, 1);
end;
$$;
revoke execute on function public.kb_pending_documents(text, integer) from public, anon, authenticated;
grant execute on function public.kb_pending_documents(text, integer) to service_role;

create or replace function public.kb_pending_count(p_model text)
returns integer
language sql
security definer
stable
set search_path = public
as $$
  select count(*)::integer from public.kb_documents d
   where not exists (select 1 from public.kb_document_models m where m.document_id = d.id and m.model = p_model);
$$;
revoke execute on function public.kb_pending_count(text) from public, anon, authenticated;
grant execute on function public.kb_pending_count(text) to service_role;

-- Deletes the AI's data made by any model NOT in the keep list (the "clean
-- up" step, run only after a cut-over has been checked). Returns chunks removed.
create or replace function public.kb_cleanup_models(p_keep text[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n integer;
begin
  perform private.require_server();
  -- An empty list would wipe the AI's whole index (AOE-SEC-07).
  if p_keep is null or cardinality(p_keep) = 0 then
    raise exception 'kb_cleanup_models needs at least one model to keep.';
  end if;
  delete from public.kb_chunks where embedding_model is null or embedding_model <> all (p_keep);
  get diagnostics v_n = row_count;
  delete from public.kb_document_models where model <> all (p_keep);
  return v_n;
end;
$$;
revoke execute on function public.kb_cleanup_models(text[]) from public, anon, authenticated;
grant execute on function public.kb_cleanup_models(text[]) to service_role;

-- Which of the hub's AI providers is resting after hitting a limit, so the
-- answer/translation AI can fall back (Gemini first, then Groq) and return.
create table if not exists public.ai_provider_state (
  provider text primary key,
  rested_until timestamptz,
  strikes integer not null default 0,
  last_error text,
  last_ok_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.ai_provider_state enable row level security;

-- ============================================================================
-- Translation (Step 6a). Three written languages (English, Simplified and
-- Traditional Chinese) live in the app's files. Every other language is added
-- by AI and kept here; posts, comments and notices are translated on demand
-- and remembered so the same text is never translated twice.
-- All of these are reached only by the server (service role).
-- ============================================================================

create table if not exists public.ui_languages (
  code text primary key check (code ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  english_name text not null,
  native_name text not null,
  status text not null default 'building' check (status in ('building', 'ready', 'failed')),
  done_keys integer not null default 0,
  total_keys integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid
);
alter table public.ui_languages enable row level security;

create table if not exists public.ui_strings (
  lang text not null references public.ui_languages (code) on delete cascade,
  key text not null,
  value text not null,
  primary key (lang, key)
);
alter table public.ui_strings enable row level security;

-- One row per translated field of a post, comment, notice or notification.
-- source_hash changes when the author edits the text, which makes the row
-- stale. translated is NULL when the text is already in the target language.
create table if not exists public.content_translations (
  item_type text not null check (item_type in ('experience-post', 'file', 'comment', 'notice', 'notification')),
  item_id text not null,
  field text not null,
  target_lang text not null,
  source_hash text not null,
  source_lang text,
  translated text,
  method text not null check (method in ('opencc', 'ai', 'same')),
  created_at timestamptz not null default now(),
  primary key (item_type, item_id, field, target_lang)
);
alter table public.content_translations enable row level security;

-- Daily counters behind the translation caps. kind: 'content' (posts etc.),
-- 'ui' (interface strings of a new language), 'language' (languages added).
create table if not exists public.translation_usage (
  day date not null,
  kind text not null,
  used integer not null default 0,
  primary key (day, kind)
);
alter table public.translation_usage enable row level security;

-- Takes p_n units from today's allowance for p_kind. Returns false (and takes
-- nothing) if that would go over p_cap. Atomic, so parallel requests cannot
-- jointly overspend.
create or replace function public.take_translation_budget(p_kind text, p_n integer, p_cap integer)
returns boolean
language plpgsql
volatile
set search_path = public
as $$
declare
  v_used integer;
begin
  insert into public.translation_usage (day, kind, used) values (current_date, p_kind, 0)
  on conflict (day, kind) do nothing;
  update public.translation_usage set used = used + p_n
   where day = current_date and kind = p_kind and used + p_n <= p_cap
  returning used into v_used;
  return v_used is not null;
end;
$$;

-- Gives back unused units (a request that failed after taking them).
create or replace function public.refund_translation_budget(p_kind text, p_n integer)
returns void
language sql
volatile
set search_path = public
as $$
  update public.translation_usage set used = greatest(0, used - p_n) where day = current_date and kind = p_kind;
$$;

-- A translation is deleted together with the text it translates (promised in
-- the Terms and Privacy Policy). Notices are keyed "<kind>:<item id>".
create or replace function private.drop_translations()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  if tg_argv[0] = 'notice' then
    v_id := old.item_kind || ':' || old.item_id::text;
  else
    v_id := old.id::text;
  end if;
  delete from public.content_translations where item_type = tg_argv[0] and item_id = v_id;
  return old;
end;
$$;

drop trigger if exists drop_translations_experience on public.experience_posts;
create trigger drop_translations_experience after delete on public.experience_posts
  for each row execute function private.drop_translations('experience-post');
drop trigger if exists drop_translations_file on public.file_posts;
create trigger drop_translations_file after delete on public.file_posts
  for each row execute function private.drop_translations('file');
drop trigger if exists drop_translations_comment on public.comments;
create trigger drop_translations_comment after delete on public.comments
  for each row execute function private.drop_translations('comment');
drop trigger if exists drop_translations_notification on public.notifications;
create trigger drop_translations_notification after delete on public.notifications
  for each row execute function private.drop_translations('notification');
drop trigger if exists drop_translations_notice on public.item_notices;
create trigger drop_translations_notice after delete on public.item_notices
  for each row execute function private.drop_translations('notice');

insert into public.hub_settings (key, value) values
  ('translation_daily_cap', '2000'::jsonb),
  ('new_language_daily_cap', '3'::jsonb),
  ('max_ai_languages', '30'::jsonb)
on conflict (key) do nothing;

-- ---- Questions: "I don't know" posts a question to the Experience Board ----
-- (Replaces the admin inbox, chat5/6.) A question is an ordinary Experience
-- Board post in the "question" category. Current Verified members and
-- Answerers are told a question needs an answer; the asker is told about
-- every comment. Only answers from a current Answerer or Verified member
-- feed the AI (see the indexer), and they leave the AI's data the moment they
-- are deleted, hidden or no longer eligible.

-- The old admin inbox and everything that served it.
do $$
begin
  -- Only when the old table is still there (a database from before this
  -- change). Written with EXECUTE so nothing here names the table until it is
  -- known to exist; dropping the table also drops its triggers and policies.
  if to_regclass('public.admin_questions') is not null then
    execute 'drop table public.admin_questions cascade';
  end if;
end $$;
drop function if exists public.limit_open_admin_questions();
drop function if exists public.remove_kb_document_for_deleted_question();
drop function if exists public.retract_admin_answer(uuid);
drop function if exists public.answer_admin_question(uuid, text);
delete from public.kb_documents where source_type = 'admin-answer';

alter table public.experience_posts drop constraint if exists experience_posts_category_check;
alter table public.experience_posts add constraint experience_posts_category_check
  check (category in ('philosophy', 'starting-out', 'milestones', 'struggles', 'curriculum-reviews', 'reflections', 'just-sharing', 'question'));

create or replace function private.limit_daily_questions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select count(*) from public.experience_posts
       where author_id = new.author_id and category = 'question' and created_at > now() - interval '1 day') >= 5 then
    raise exception 'You can post up to 5 questions a day. Please try again tomorrow.';
  end if;
  return new;
end;
$$;

drop trigger if exists experience_posts_question_limit on public.experience_posts;
create trigger experience_posts_question_limit before insert on public.experience_posts
  for each row when (new.category = 'question') execute function private.limit_daily_questions();

create or replace function private.notify_question_asked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id,
         'A question needs an answer: "' || left(coalesce(nullif(new.title, ''), new.body), 120) || '"',
         'question-asked', jsonb_build_object('post_id', new.id)
    from public.user_roles r
    join public.profiles p on p.id = r.user_id and p.account_status = 'active'
   where r.role in ('answerer', 'verified') and r.user_id <> new.author_id;
  return new;
end;
$$;

drop trigger if exists experience_posts_question_notify on public.experience_posts;
create trigger experience_posts_question_notify after insert on public.experience_posts
  for each row when (new.category = 'question') execute function private.notify_question_asked();

create or replace function private.notify_question_answered()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_asker uuid;
  v_category text;
begin
  -- A reply to a comment is part of a conversation, not a new answer.
  if new.parent_comment_id is not null then return new; end if;
  if new.parent_type <> 'experience-post' then return new; end if;
  select author_id, category into v_asker, v_category from public.experience_posts where id = new.parent_id;
  if v_category = 'question' and v_asker is not null and v_asker <> new.author_id then
    insert into public.notifications (user_id, body, kind, data)
    values (v_asker, 'Someone answered your question.', 'question-answered',
            jsonb_build_object('post_id', new.parent_id, 'comment_id', new.id));
  end if;
  return new;
end;
$$;

drop trigger if exists comments_question_answered on public.comments;
create trigger comments_question_answered after insert on public.comments
  for each row execute function private.notify_question_answered();

-- ---- Replies to comments ----
-- A reply is a comment whose parent_comment_id points at another comment. One
-- level only: the parent must be a top-level comment on the SAME post or file,
-- and not deleted. Who may reply is decided by the same insert policy as for
-- comments (signed in, active, not restricted), so a member who cannot comment
-- cannot reply either.
create or replace function private.check_comment_reply()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p record;
begin
  if new.parent_comment_id is null then return new; end if;
  select parent_type, parent_id, parent_comment_id, deleted_at, type into p
    from public.comments where id = new.parent_comment_id;
  if not found or p.deleted_at is not null
     or p.parent_type <> new.parent_type or p.parent_id <> new.parent_id
     or p.parent_comment_id is not null then
    raise exception 'You can only reply to a comment on this post.';
  end if;
  new.type := p.type;
  return new;
end;
$$;

drop trigger if exists comments_check_reply on public.comments;
create trigger comments_check_reply before insert on public.comments
  for each row execute function private.check_comment_reply();

-- The writer of a comment is told when someone replies to it.
create or replace function private.notify_comment_reply()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  if new.parent_comment_id is null then return new; end if;
  select author_id into v_owner from public.comments where id = new.parent_comment_id;
  if v_owner is not null and v_owner <> new.author_id and private.author_is_active(v_owner) then
    insert into public.notifications (user_id, body, kind, data)
    values (v_owner, 'Someone replied to your comment.', 'comment-reply',
            jsonb_build_object('post_type', new.parent_type, 'post_id', new.parent_id, 'comment_id', new.id));
  end if;
  return new;
end;
$$;

drop trigger if exists comments_reply_notify on public.comments;
create trigger comments_reply_notify after insert on public.comments
  for each row execute function private.notify_comment_reply();

-- The AI must never quote a community answer that has been deleted, hidden or
-- is no longer eligible. These remove its copy straight away; the indexer
-- also rebuilds the set from the current state on every run.
create or replace function private.drop_kb_for_comment(p_comment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents where source_type = 'community-answer' and source_id = p_comment_id;
end;
$$;

create or replace function private.drop_kb_answers_by(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents
   where source_type = 'community-answer'
     and source_id in (select id from public.comments where author_id = p_user);
end;
$$;

create or replace function private.drop_kb_answers_on_post(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.kb_documents
   where source_type = 'community-answer'
     and source_id in (select id from public.comments where parent_type = 'experience-post' and parent_id = p_post_id);
end;
$$;

create or replace function private.comment_deleted_remove_kb()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.drop_kb_for_comment(old.id);
  return old;
end;
$$;

-- Comments point at their post by id only (no foreign key, because a comment
-- can sit on either board), so deleting a post must remove its comments
-- itself — which also fires the trigger above for each answer.
create or replace function private.delete_comments_of_post()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.comments
   where parent_id = old.id
     and parent_type = case tg_table_name when 'file_posts' then 'file' else 'experience-post' end;
  return old;
end;
$$;

drop trigger if exists experience_posts_delete_comments on public.experience_posts;
create trigger experience_posts_delete_comments after delete on public.experience_posts
  for each row execute function private.delete_comments_of_post();
drop trigger if exists file_posts_delete_comments on public.file_posts;
create trigger file_posts_delete_comments after delete on public.file_posts
  for each row execute function private.delete_comments_of_post();

drop trigger if exists comments_remove_kb on public.comments;
create trigger comments_remove_kb after delete on public.comments
  for each row execute function private.comment_deleted_remove_kb();

-- ---- Bring-your-own AI key -------------------------------------------------

-- The key itself is in Vault; this table only remembers which provider/model
-- and which Vault secret. The browser can read its own row (never the key).
create table if not exists public.user_ai_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  provider text not null check (provider in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow')),
  model text not null check (char_length(model) between 1 and 100),
  vault_secret_id uuid not null,
  updated_at timestamptz not null default now()
);

alter table public.user_ai_settings drop constraint if exists user_ai_settings_provider_check;
alter table public.user_ai_settings add constraint user_ai_settings_provider_check
  check (provider in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow'));

alter table public.user_ai_settings enable row level security;

drop policy if exists "members read their own ai settings" on public.user_ai_settings;
create policy "members read their own ai settings" on public.user_ai_settings
  for select using (auth.uid() = user_id);

-- Whenever a settings row goes away (member removes their key, or their
-- account is deleted and the row cascades) the encrypted secret goes too.
create or replace function public.delete_vault_secret_for_ai_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from vault.secrets where id = old.vault_secret_id;
  return old;
end;
$$;

drop trigger if exists user_ai_settings_delete_secret on public.user_ai_settings;
create trigger user_ai_settings_delete_secret after delete on public.user_ai_settings
  for each row execute function public.delete_vault_secret_for_ai_settings();

create or replace function public.set_my_ai_key(p_provider text, p_model text, p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing uuid;
  v_secret uuid;
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if p_provider not in ('google', 'anthropic', 'openai', 'groq', 'qwen-cn', 'qwen-intl', 'zhipu', 'siliconflow') then raise exception 'Unsupported provider.'; end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/-]{1,100}$' then raise exception 'Invalid model name.'; end if;
  if p_key is null or char_length(p_key) not between 8 and 512 then raise exception 'Invalid key.'; end if;

  select vault_secret_id into v_existing from public.user_ai_settings where user_id = v_uid;
  if v_existing is not null then
    perform vault.update_secret(v_existing, p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
    v_secret := v_existing;
  else
    v_secret := vault.create_secret(p_key, 'user_ai_key_' || v_uid::text, 'AOEhub member AI key');
  end if;

  insert into public.user_ai_settings (user_id, provider, model, vault_secret_id)
  values (v_uid, p_provider, p_model, v_secret)
  on conflict (user_id) do update
    set provider = excluded.provider, model = excluded.model,
        vault_secret_id = excluded.vault_secret_id, updated_at = now();
end;
$$;

create or replace function public.remove_my_ai_key()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.user_ai_settings where user_id = auth.uid();
$$;

-- Server-only: hands the decrypted key to the chat route for one request.
-- Not callable by browsers under any role except the service role.
create or replace function public.get_user_ai_key(p_user_id uuid)
returns table (provider text, model text, api_key text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  select s.provider, s.model, v.decrypted_secret
  from public.user_ai_settings s
  join vault.decrypted_secrets v on v.id = s.vault_secret_id
  where s.user_id = p_user_id;
end;
$$;
revoke execute on function public.get_user_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.get_user_ai_key(uuid) to service_role;

revoke execute on function public.set_my_ai_key(text, text, text) from public, anon;
grant execute on function public.set_my_ai_key(text, text, text) to authenticated;
revoke execute on function public.remove_my_ai_key() from public, anon;
grant execute on function public.remove_my_ai_key() to authenticated;
revoke execute on function public.get_user_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.get_user_ai_key(uuid) to service_role;

-- ============================================================================
-- The hub's own AI key pool (Step 7). The Creator adds keys for the hub's
-- answer, translation and search AI in the Creator panel; they are stored
-- encrypted in Supabase Vault, exactly like members' own keys, and can never
-- be shown again — only a label and the last four characters. Keys in the
-- server's settings file keep working alongside these.
-- ============================================================================
create table if not exists public.hub_ai_keys (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('google', 'groq', 'qwen-intl', 'qwen-cn')),
  label text not null check (char_length(label) between 1 and 60),
  hint text not null,
  key_hash text not null unique,
  vault_secret_id uuid not null,
  active boolean not null default true,
  sort_order integer generated always as identity,
  created_at timestamptz not null default now(),
  created_by uuid,
  last_check_at timestamptz,
  last_check_ok boolean,
  last_check_note text
);
alter table public.hub_ai_keys enable row level security;

create or replace function public.delete_vault_secret_for_hub_key()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from vault.secrets where id = old.vault_secret_id;
  return old;
end;
$$;

drop trigger if exists hub_ai_keys_delete_secret on public.hub_ai_keys;
create trigger hub_ai_keys_delete_secret after delete on public.hub_ai_keys
  for each row execute function public.delete_vault_secret_for_hub_key();

create or replace function public.add_hub_ai_key(p_provider text, p_label text, p_key text)
returns uuid
language plpgsql
security definer
volatile
set search_path = public, extensions
as $$
declare
  v_id uuid := gen_random_uuid();
  v_secret uuid;
  v_hash text;
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_provider not in ('google', 'groq', 'qwen-intl', 'qwen-cn') then raise exception 'Unsupported service.'; end if;
  if p_label is null or char_length(btrim(p_label)) not between 1 and 60 then raise exception 'Give the key a short name (up to 60 characters).'; end if;
  if p_key is null or char_length(p_key) not between 8 and 512 or p_key !~ '^[A-Za-z0-9._~+/=-]+$' then raise exception 'That does not look like an API key.'; end if;
  v_hash := encode(digest(p_key, 'sha256'), 'hex');
  if exists (select 1 from public.hub_ai_keys where key_hash = v_hash) then raise exception 'That key is already in the pool.'; end if;
  v_secret := vault.create_secret(p_key, 'hub_ai_key_' || v_id::text, 'AOEhub hub AI key');
  insert into public.hub_ai_keys (id, provider, label, hint, key_hash, vault_secret_id, created_by)
  values (v_id, p_provider, btrim(p_label), right(p_key, 4), v_hash, v_secret, auth.uid());
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'hub_ai_key_added', 'provider', p_provider, 'label', btrim(p_label)));
  return v_id;
end;
$$;

create or replace function public.set_hub_ai_key_active(p_id uuid, p_active boolean)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  update public.hub_ai_keys set active = coalesce(p_active, active) where id = p_id;
  if not found then raise exception 'No such key.'; end if;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'hub_ai_key_active', 'id', p_id, 'active', p_active));
end;
$$;

create or replace function public.remove_hub_ai_key(p_id uuid)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  delete from public.hub_ai_keys where id = p_id;
  if not found then raise exception 'No such key.'; end if;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'hub_ai_key_removed', 'id', p_id));
end;
$$;

-- Creator panel list: never includes the key itself.
create or replace function public.list_hub_ai_keys()
returns table (id uuid, provider text, label text, hint text, active boolean, created_at timestamptz,
               last_check_at timestamptz, last_check_ok boolean, last_check_note text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  return query
    select k.id, k.provider, k.label, k.hint, k.active, k.created_at, k.last_check_at, k.last_check_ok, k.last_check_note
      from public.hub_ai_keys k order by k.sort_order;
end;
$$;

-- Server only (service role): the decrypted keys the AI code uses, active ones
-- first in the order they were added; and the result of a test.
create or replace function public.hub_ai_key_secrets(p_only_active boolean default true)
returns table (id uuid, provider text, label text, api_key text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  -- Returns the hub's decrypted AI keys: server only, checked here too (AOE-SEC-07).
  perform private.require_server();
  return query
  select k.id, k.provider, k.label, v.decrypted_secret
    from public.hub_ai_keys k
    join vault.decrypted_secrets v on v.id = k.vault_secret_id
   where (not p_only_active or k.active)
   order by k.sort_order;
end;
$$;
revoke execute on function public.hub_ai_key_secrets(boolean) from public, anon, authenticated;
grant execute on function public.hub_ai_key_secrets(boolean) to service_role;

create or replace function public.record_hub_ai_key_check(p_id uuid, p_ok boolean, p_note text)
returns void
language sql
volatile
security definer
set search_path = public
as $$
  update public.hub_ai_keys set last_check_at = now(), last_check_ok = p_ok, last_check_note = left(p_note, 200) where id = p_id;
$$;
revoke execute on function public.record_hub_ai_key_check(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.record_hub_ai_key_check(uuid, boolean, text) to service_role;

-- ============================================================================
-- Moderation actions (chat6: Roles & moderation powers; Trust & safety)
-- Every one of these checks the caller's role on the server, every time,
-- writes the activity log, and tells the affected person privately. None of
-- them announces anything publicly.
-- ============================================================================

-- Delete (to the trash) a file post, experience post or comment.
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
    format('Your %s was removed because it broke our rules: %s.', v_label, v_reason.label),
    'content-removed',
    jsonb_build_object('item_kind', p_kind, 'reason', p_reason)
  );
end;
$$;

-- Settle a report without acting on the content.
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

-- Creator only: put a deleted item back (the same as undoing its deletion).
create or replace function public.restore_item(p_kind text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_log_id bigint;
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can restore.';
  end if;
  select l.id into v_log_id from public.activity_log l
   where l.action = 'delete' and l.target_kind = p_kind and l.target_id = p_id
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc limit 1;
  if v_log_id is null then raise exception 'That item is not in the trash.'; end if;
  perform public.undo_activity(v_log_id);
end;
$$;

-- Creator only: everything currently in the trash, with a snapshot.
create or replace function public.list_trash()
returns table (kind text, id uuid, title text, author_id uuid, deleted_at timestamptz, deleted_by uuid, deleted_reason text, snapshot jsonb)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see deleted items.';
  end if;
  return query
    select 'file'::text, t.id, t.title, t.author_id, t.deleted_at, t.deleted_by, t.deleted_reason, to_jsonb(t)
      from public.file_posts t where t.deleted_at is not null
    union all
    select 'post'::text, t.id, coalesce(t.title, left(t.body, 80)), t.author_id, t.deleted_at, t.deleted_by, t.deleted_reason, to_jsonb(t)
      from public.experience_posts t where t.deleted_at is not null
    union all
    select 'comment'::text, t.id, left(t.body, 80), t.author_id, t.deleted_at, t.deleted_by, t.deleted_reason, to_jsonb(t)
      from public.comments t where t.deleted_at is not null
    order by 5 desc;
end;
$$;

-- Creator only: give or take away a role. The Creator role itself is never
-- handed out here (it is set directly in the database; see RECOVERY.md).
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
  v_body text;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can give roles.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be given here.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'That person does not exist.'; end if;
  if p_role in ('watcher', 'deacon') and private.setting_true('require_2fa_staff')
     and not exists (select 1 from auth.mfa_factors where user_id = p_user_id and status = 'verified') then
    raise exception 'They need to turn on two-step sign-in (Settings) before they can be made a %.', v_def.label;
  end if;

  insert into public.user_roles (user_id, role, granted_by) values (p_user_id, p_role, v_uid)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then return; end if;

  perform private.log_activity(v_uid, 'role-granted', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));

  v_body := case p_role
    when 'watcher'  then 'You have been chosen by the Creator to become a Watcher. You can now see every post, comment and file, review reports, add notices, warn and delete.'
    when 'deacon'   then 'You have been chosen by the Creator to become a Deacon. You can now see every post and comment, review their reports, add notices, warn and delete.'
    when 'answerer' then 'The Creator has made you an Answerer. Your posts, files and comments are pinned to the top and an A badge appears next to your name.'
    when 'verified' then 'The Creator has verified you. A V badge appears next to your name and your comments are highlighted.'
    else format('The Creator has given you the %s role.', v_def.label)
  end;
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, v_body, 'role-granted', jsonb_build_object('role', p_role));
end;
$$;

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

  if p_role = 'verified' then
    delete from public.verified_pins where user_id = p_user_id;
  end if;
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

drop function if exists public.record_account_deletion(uuid, uuid);

-- Records that the signed-in person accepted a version of a document.
create or replace function public.accept_terms(p_kind text, p_version text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Sign in required.'; end if;
  if not exists (select 1 from public.terms_versions where kind = p_kind and version = p_version) then
    raise exception 'Unknown document version.';
  end if;
  insert into public.terms_acceptances (user_id, kind, version) values (auth.uid(), p_kind, p_version)
  on conflict do nothing;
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

revoke execute on function public.soft_delete_item(text, uuid, text) from public, anon;
revoke execute on function public.dismiss_report(uuid, text) from public, anon;
revoke execute on function public.restore_item(text, uuid) from public, anon;
revoke execute on function public.list_trash() from public, anon;
revoke execute on function public.grant_role(uuid, text) from public, anon;
revoke execute on function public.revoke_role(uuid, text) from public, anon;
revoke execute on function public.accept_terms(text, text) from public, anon;
revoke execute on function public.pending_terms(text) from public, anon;
grant execute on function public.soft_delete_item(text, uuid, text) to authenticated;
grant execute on function public.dismiss_report(uuid, text) to authenticated;
grant execute on function public.restore_item(text, uuid) to authenticated;
grant execute on function public.list_trash() to authenticated;
grant execute on function public.grant_role(uuid, text) to authenticated;
grant execute on function public.revoke_role(uuid, text) to authenticated;
grant execute on function public.accept_terms(text, text) to authenticated;
grant execute on function public.pending_terms(text) to authenticated;

-- ---- Retire the old is_admin flag ------------------------------------------
-- Everything above now decides by role. Anyone who held the old flag becomes
-- Creator (the closest match: they could do everything), the flag and the
-- public is_admin() function go, and from now on the Creator role is set
-- only in the database (see RECOVERY.md). Must stay last: it drops things the
-- older definitions above depended on.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_admin') then
    execute 'insert into public.user_roles (user_id, role) select id, ''creator'' from public.profiles where is_admin on conflict do nothing';
    execute 'alter table public.profiles drop column is_admin';
  end if;
end $$;
drop function if exists public.is_admin(uuid);
drop function if exists private.is_admin(uuid);


-- ============================================================================
-- Warnings, notices, suspension, account deletion (chat6: Warnings, Roles)
-- ============================================================================

-- Looks up an item's author and a snapshot of it (for evidence). Raises if it
-- is missing or already in the trash.
create or replace function private.item_snapshot(p_kind text, p_id uuid, out o_author uuid, out o_row jsonb)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if p_kind = 'file' then
    select author_id, to_jsonb(t) into o_author, o_row from public.file_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'post' then
    select author_id, to_jsonb(t) into o_author, o_row from public.experience_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'comment' then
    select author_id, to_jsonb(t) into o_author, o_row from public.comments t where id = p_id and deleted_at is null;
  end if;
  if o_row is null then raise exception 'That item does not exist or is already deleted.'; end if;
end;
$$;

-- Settles every open report on an item and returns the ids (so an undo can
-- reopen exactly those).
create or replace function private.settle_reports(p_kind text, p_id uuid)
returns uuid[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := case p_kind when 'file' then 'file' when 'post' then 'experience-post' else 'comment' end;
  v_ids uuid[];
begin
  select coalesce(array_agg(id), '{}') into v_ids
    from public.reports where target_type = v_type and target_id = p_id and status = 'open';
  update public.reports set status = 'resolved' where id = any (v_ids);
  return v_ids;
end;
$$;

-- Warn the person who posted something. The reason sets the level.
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
  values (v_author, v_body, 'warning', jsonb_build_object('level', v_reason.level, 'reason', p_reason, 'restricted', v_restricted));
end;
$$;

-- Add or edit the notice shown above a post, file or comment.
create or replace function public.set_notice(p_kind text, p_id uuid, p_body text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_author uuid;
  v_row jsonb;
  v_prev public.item_notices;
  v_body text;
  v_reports uuid[];
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'notice') then raise exception 'You are not allowed to add a notice here.'; end if;

  select o_author, o_row into v_author, v_row from private.item_snapshot(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  v_tier := private.top_reviewer_role(v_uid);
  v_body := nullif(btrim(coalesce(p_body, '')), '');
  if v_body is null then v_body := 'Content below is not fully correct.'; end if;
  if char_length(v_body) > 500 then raise exception 'A notice can be at most 500 characters.'; end if;

  select * into v_prev from public.item_notices where item_kind = p_kind and item_id = p_id;
  -- Only the Creator can change or remove a notice the Creator added.
  if found and v_prev.tier = 'creator' and v_tier <> 'creator' then
    raise exception 'Only the Creator can change this notice.';
  end if;

  insert into public.item_notices (item_kind, item_id, body, tier)
  values (p_kind, p_id, v_body, v_tier)
  on conflict (item_kind, item_id) do update set body = excluded.body, tier = excluded.tier, set_at = now();

  v_reports := private.settle_reports(p_kind, p_id);
  perform private.clear_pins_for_item(p_kind, p_id);
  if p_kind = 'comment' then perform private.drop_kb_for_comment(p_id); end if;

  perform private.log_activity(
    v_uid, 'notice-set', p_kind, p_id, v_author, null,
    jsonb_build_object('body', v_body, 'tier', v_tier, 'resolved_reports', to_jsonb(v_reports),
                       'previous', case when v_prev.item_id is null then null
                                        else jsonb_build_object('body', v_prev.body, 'tier', v_prev.tier, 'set_at', v_prev.set_at) end,
                       'snapshot', v_row)
  );
end;
$$;

create or replace function public.remove_notice(p_kind text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_prev public.item_notices;
  v_author uuid;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'notice') then raise exception 'You are not allowed to change notices here.'; end if;

  select * into v_prev from public.item_notices where item_kind = p_kind and item_id = p_id;
  if not found then raise exception 'There is no notice to remove.'; end if;

  v_tier := private.top_reviewer_role(v_uid);
  if v_prev.tier = 'creator' and v_tier <> 'creator' then raise exception 'Only the Creator can remove this notice.'; end if;

  v_author := private.item_author(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  delete from public.item_notices where item_kind = p_kind and item_id = p_id;

  perform private.log_activity(
    v_uid, 'notice-removed', p_kind, p_id, v_author, null,
    jsonb_build_object('previous', jsonb_build_object('body', v_prev.body, 'tier', v_prev.tier, 'set_at', v_prev.set_at))
  );
end;
$$;

-- Take back a deletion, a dismissed report, a warning or a notice change
-- (Creator only). Nothing in the log is edited: an "undo" row points at the
-- original. Deletions, notices and dismissals undo newest first per item;
-- warnings can be undone in any order because counts are recalculated.
create or replace function public.undo_activity(p_log_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_log public.activity_log;
  v_report_id uuid;
  v_warning public.warnings;
  v_prev jsonb;
  v_red integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can undo.';
  end if;

  select * into v_log from public.activity_log where id = p_log_id for update;
  if not found then raise exception 'That entry does not exist.'; end if;
  if v_log.undoes is not null then raise exception 'An undo cannot be undone.'; end if;
  if exists (select 1 from public.activity_log where undoes = p_log_id) then raise exception 'That entry was already undone.'; end if;
  if v_log.action not in ('delete', 'dismiss-report', 'warn', 'notice-set', 'notice-removed', 'suspend', 'restrict', 'delete-account') then
    raise exception 'That kind of entry cannot be undone yet.';
  end if;

  if v_log.action <> 'warn' and exists (
    select 1 from public.activity_log n
     where n.id > v_log.id and n.target_kind = v_log.target_kind and n.target_id = v_log.target_id
       and n.action not in ('warn', 'restore-account')
       and n.undoes is null
       and not exists (select 1 from public.activity_log u where u.undoes = n.id)
  ) then
    raise exception 'Undo the newer change on this item first.';
  end if;

  if v_log.action = 'delete' then
    if v_log.target_kind = 'file' then
      update public.file_posts set deleted_at = null, deleted_by = null, deleted_reason = null where id = v_log.target_id and deleted_at is not null;
    elsif v_log.target_kind = 'post' then
      update public.experience_posts set deleted_at = null, deleted_by = null, deleted_reason = null where id = v_log.target_id and deleted_at is not null;
    else
      update public.comments set deleted_at = null, deleted_by = null, deleted_reason = null where id = v_log.target_id and deleted_at is not null;
    end if;
    if not found then raise exception 'The item no longer exists.'; end if;

  elsif v_log.action = 'dismiss-report' then
    update public.reports set status = 'open' where id = v_log.target_id and status = 'dismissed';
    if not found then raise exception 'The report no longer exists.'; end if;

  elsif v_log.action = 'warn' then
    select * into v_warning from public.warnings where id = (v_log.details ->> 'warning_id')::uuid for update;
    if not found or v_warning.undone_at is not null then raise exception 'That warning was already undone.'; end if;
    update public.warnings set undone_at = now(), undone_by = v_uid where id = v_warning.id;

    select red into v_red from private.warning_counts(v_warning.user_id);
    if v_red < 3 then
      update public.restrictions set lifted_at = now(), lifted_reason = 'A warning was withdrawn'
       where user_id = v_warning.user_id and lifted_at is null and ends_at > now();
    end if;
    insert into public.notifications (user_id, body, kind, data)
    values (v_warning.user_id,
            format('A warning was withdrawn. Your record is now: %s.', private.record_text(v_warning.user_id)),
            'warning-withdrawn', jsonb_build_object('warning_id', v_warning.id));

  elsif v_log.action in ('suspend', 'delete-account') then
    if (select account_status from public.profiles where id = v_log.target_id)
       is distinct from (case v_log.action when 'suspend' then 'suspended' else 'deleted' end) then
      raise exception 'That account is no longer %.', case v_log.action when 'suspend' then 'suspended' else 'deleted' end;
    end if;
    perform private.apply_account_status(v_uid, v_log.target_id, 'active', null);
    insert into public.notifications (user_id, body, kind, data)
    values (v_log.target_id,
            case v_log.action when 'suspend' then 'Your suspension was lifted. You can use your account again.' else 'Your account was restored.' end,
            'account-restored', jsonb_build_object('undid', v_log.action));

  elsif v_log.action = 'restrict' then
    update public.restrictions set lifted_at = now(), lifted_reason = 'Undone by the Creator'
     where id = (v_log.details ->> 'restriction_id')::uuid and lifted_at is null;
    insert into public.notifications (user_id, body, kind, data)
    values (v_log.target_id, 'Your restriction was lifted.', 'restriction-lifted', '{}'::jsonb);

  elsif v_log.action in ('notice-set', 'notice-removed') then
    v_prev := v_log.details -> 'previous';
    if v_prev is null or jsonb_typeof(v_prev) = 'null' then
      delete from public.item_notices where item_kind = v_log.target_kind and item_id = v_log.target_id;
    else
      insert into public.item_notices (item_kind, item_id, body, tier, set_at)
      values (v_log.target_kind, v_log.target_id, v_prev ->> 'body', v_prev ->> 'tier', (v_prev ->> 'set_at')::timestamptz)
      on conflict (item_kind, item_id) do update set body = excluded.body, tier = excluded.tier, set_at = excluded.set_at;
    end if;
  end if;

  -- Reports that this action had settled come back, exactly as they were.
  if v_log.action in ('delete', 'warn', 'notice-set') then
    for v_report_id in select (jsonb_array_elements_text(coalesce(v_log.details -> 'resolved_reports', '[]'::jsonb)))::uuid loop
      update public.reports set status = 'open' where id = v_report_id and status = 'resolved';
    end loop;
  end if;

  perform private.log_activity(
    v_uid, 'undo', v_log.target_kind, v_log.target_id, v_log.subject_user_id, v_log.reason_code,
    jsonb_build_object('undid_action', v_log.action), p_log_id
  );
end;
$$;

-- Emergency suspension (a Watcher or the Creator; never a Deacon). Takes effect
-- at once: the account cannot sign in, post, upload or comment and its
-- content is hidden until the Creator decides.
create or replace function public.suspend_account(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason public.moderation_reasons;
  v_status text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'user', 'suspend') then raise exception 'You are not allowed to suspend accounts.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot suspend yourself.'; end if;
  if private.is_reviewer(p_user_id) then
    raise exception 'Staff accounts cannot be suspended here. Ask the Creator to remove the role first.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'suspend' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'suspend' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many suspensions in the last hour. Ask the Creator.';
  end if;

  select account_status into v_status from public.profiles where id = p_user_id;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'active' then raise exception 'That account is already suspended or deleted.'; end if;

  update public.profiles
     set account_status = 'suspended', account_status_reason = p_reason, account_status_by = v_uid, account_status_changed_at = now()
   where id = p_user_id;
  -- A far-future date, not 'infinity': the auth service cannot read infinity
  -- and would answer "Database error querying schema" instead of "banned".
  update auth.users set banned_until = now() + interval '100 years' where id = p_user_id;
  perform private.drop_kb_for_author(p_user_id);

  perform private.log_activity(v_uid, 'suspend', 'user', p_user_id, p_user_id, p_reason,
                               jsonb_build_object('reason_label', v_reason.label));

  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id,
          format('Your account was suspended while the hub''s Creator reviews it. Reason: %s.', v_reason.label),
          'account-suspended', jsonb_build_object('reason', p_reason));
  perform private.notify_creators(
    format('An account was suspended for: %s. Open the Creator panel to review it.', v_reason.label),
    'suspension-review', jsonb_build_object('user_id', p_user_id, 'reason', p_reason));
end;
$$;

-- Creator only: set an account's standing. 'active' lifts a suspension or
-- restores a deleted account (within the 30 days); 'deleted' disables it.
-- Moves an account between active / suspended / deleted: the status, the
-- sign-in ban, the AI's copy of their content and any open referral. Used by
-- set_account_status() and by undo_activity(). Returns the previous status.
create or replace function private.apply_account_status(p_actor uuid, p_user uuid, p_status text, p_reason text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old text;
begin
  select account_status into v_old from public.profiles where id = p_user for update;
  if v_old is null then raise exception 'That person does not exist.'; end if;

  update public.profiles
     set account_status = p_status, account_status_reason = p_reason, account_status_by = p_actor,
         account_status_changed_at = now()
   where id = p_user;
  -- A far-future date, not 'infinity': the auth service cannot read infinity
  -- and would answer "Database error querying schema" instead of "banned".
  update auth.users
     set banned_until = case when p_status = 'active' then null else now() + interval '100 years' end
   where id = p_user;

  if p_status <> 'active' then
    perform private.drop_kb_for_author(p_user);
  end if;
  if p_status = 'deleted' then
    update public.account_referrals set status = 'deleted', decided_by = p_actor, decided_at = now()
     where user_id = p_user and status = 'open';
  end if;
  return v_old;
end;
$$;

-- Creator only: set an account's standing. 'active' lifts a suspension or
-- restores a deleted account (within the 30 days) and is recorded as an undo
-- of the suspension/deletion; 'deleted' disables it.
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

-- Any member may delete their own account. It is disabled and hidden at once
-- and erased for good after 30 days; until then the Creator can restore it.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile jsonb;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if private.has_role(v_uid, 'creator') then
    raise exception 'The Creator account cannot be deleted from here. See RECOVERY.md.';
  end if;
  select to_jsonb(p) into v_profile from public.profiles p where id = v_uid and account_status <> 'deleted';
  if v_profile is null then raise exception 'That account is already deleted.'; end if;

  update public.profiles
     set account_status = 'deleted', account_status_reason = 'deleted by the member', account_status_by = v_uid,
         account_status_changed_at = now()
   where id = v_uid;
  update auth.users set banned_until = now() + interval '100 years' where id = v_uid;
  perform private.drop_kb_for_author(v_uid);

  perform private.log_activity(v_uid, 'delete-account', 'user', v_uid, v_uid, null,
                               jsonb_build_object('by', 'self', 'profile', v_profile));
end;
$$;

-- Creator only: apply the normal one-week restriction by hand (for example
-- after reviewing a suspension).
create or replace function public.restrict_account(p_user_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason public.moderation_reasons;
  v_restriction uuid;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  select * into v_reason from public.moderation_reasons where code = p_reason and active and 'warn' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'That person does not exist.'; end if;

  insert into public.restrictions (user_id, set_by, ends_at) values (p_user_id, v_uid, now() + interval '7 days')
  returning id into v_restriction;
  perform private.log_activity(v_uid, 'restrict', 'user', p_user_id, p_user_id, p_reason,
                               jsonb_build_object('reason_label', v_reason.label, 'days', 7, 'restriction_id', v_restriction));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, 'Your account is restricted for one week: you can read and download, but not post, upload or comment.',
          'restriction', jsonb_build_object('reason', p_reason));
end;
$$;

-- A Watcher or Deacon reports an account to the Creator once it reaches 5 red.
create or replace function public.report_to_creator(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_red integer;
begin
  if v_uid is null or not (private.has_role(v_uid, 'watcher') or private.has_role(v_uid, 'deacon')) then
    raise exception 'Only a Watcher or Deacon can report an account to the Creator.';
  end if;
  if p_user_id = v_uid then raise exception 'You cannot report yourself.'; end if;
  select red into v_red from private.warning_counts(p_user_id);
  if v_red < 5 then raise exception 'An account can be reported to the Creator once it has 5 red warnings.'; end if;
  if exists (select 1 from public.account_referrals where user_id = p_user_id and status = 'open') then
    raise exception 'This account has already been reported.';
  end if;

  insert into public.account_referrals (user_id, reported_by) values (p_user_id, v_uid);
  perform private.log_activity(v_uid, 'report-to-creator', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('record', private.record_text(p_user_id)));
  perform private.notify_creators('An account was reported to you at 5 red warnings. Open the Creator panel → Accounts.',
                                  'account-referral', jsonb_build_object('user_id', p_user_id));
end;
$$;

-- Creator only: decide a referral.
create or replace function public.decide_referral(p_referral_id uuid, p_decision text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ref public.account_referrals;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if p_decision not in ('delete', 'dismiss') then raise exception 'Unknown decision.'; end if;
  select * into v_ref from public.account_referrals where id = p_referral_id and status = 'open' for update;
  if not found then raise exception 'That report does not exist or was already decided.'; end if;

  if p_decision = 'delete' then
    perform public.set_account_status(v_ref.user_id, 'deleted', 'repeated violations');
  else
    update public.account_referrals set status = 'dismissed', decided_by = v_uid, decided_at = now() where id = p_referral_id;
    perform private.log_activity(v_uid, 'dismiss-referral', 'user', v_ref.user_id, v_ref.user_id, null, '{}'::jsonb);
  end if;
end;
$$;

-- What reviewers see next to a person's name: a count in words, never the
-- warnings themselves.
create or replace function public.warning_summaries(p_user_ids uuid[])
returns table (user_id uuid, green integer, yellow integer, red integer, restricted boolean, account_status text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.is_reviewer(auth.uid()) then raise exception 'Reviewers only.'; end if;
  return query
    select p.id, c.green, c.yellow, c.red, private.is_restricted(p.id), p.account_status
      from public.profiles p, lateral private.warning_counts(p.id) c
     where p.id = any (p_user_ids);
end;
$$;

-- Creator only: everything on record about one person, for review or to hand
-- to a lawyer.
create or replace function public.person_evidence(p_user_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  return jsonb_build_object(
    'profile', (select to_jsonb(p) from public.profiles p where p.id = p_user_id),
    'record', private.record_text(p_user_id),
    'warnings', coalesce((select jsonb_agg(to_jsonb(w) order by w.created_at) from public.warnings w where w.user_id = p_user_id), '[]'::jsonb),
    'restrictions', coalesce((select jsonb_agg(to_jsonb(r) order by r.started_at) from public.restrictions r where r.user_id = p_user_id), '[]'::jsonb),
    'referrals', coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at) from public.account_referrals a where a.user_id = p_user_id), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(to_jsonb(l) order by l.id) from public.activity_log l where l.subject_user_id = p_user_id), '[]'::jsonb)
  );
end;
$$;

-- ---- Erasing for good (30 days after deletion) ------------------------------
-- Run by the server (service role) from /api/cron/purge-trash, which first
-- deletes the stored files listed by list_expired_storage().


create or replace function public.purge_expired(p_days integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Never less than 30 days, whatever is asked (AOE-SEC-07): purge_expired(0) used to erase the whole trash.
  v_days integer := greatest(coalesce(p_days, 30), 30);
  v_cutoff timestamptz := now() - make_interval(days => greatest(coalesce(p_days, 30), 30));
  v_files integer;
  v_posts integer;
  v_comments integer;
  v_accounts integer;
  v_ids uuid[];
begin
  perform private.require_server();
  delete from public.file_posts where deleted_at is not null and deleted_at < v_cutoff;
  get diagnostics v_files = row_count;
  delete from public.experience_posts where deleted_at is not null and deleted_at < v_cutoff;
  get diagnostics v_posts = row_count;
  delete from public.comments where deleted_at is not null and deleted_at < v_cutoff;
  get diagnostics v_comments = row_count;
  -- An account deleted more than p_days ago (by the member or by the Creator) goes
  -- completely: its warnings, restrictions, reports about it and the activity-log
  -- entries about it, then the account itself (which takes everything it owns).
  select array_agg(id) into v_ids from public.profiles where account_status = 'deleted' and account_status_changed_at < v_cutoff;
  if v_ids is not null then
    perform set_config('app.purge_ok', 'on', true);
    delete from public.reports where (target_type in ('user', 'profile-picture') and target_id = any (v_ids))
       or (target_type = 'file' and target_id in (select id from public.file_posts where author_id = any (v_ids)))
       or (target_type = 'experience-post' and target_id in (select id from public.experience_posts where author_id = any (v_ids)))
       or (target_type = 'comment' and target_id in (select id from public.comments where author_id = any (v_ids)));
    delete from public.warnings where user_id = any (v_ids);
    delete from public.restrictions where user_id = any (v_ids);
    delete from public.account_referrals where user_id = any (v_ids);
    delete from public.activity_log where subject_user_id = any (v_ids) and action <> 'purge';
    perform set_config('app.purge_ok', 'off', true);
  end if;
  -- Removing the auth user cascades to the profile and everything it owns.
  delete from auth.users where id = any (coalesce(v_ids, '{}'::uuid[]));
  get diagnostics v_accounts = row_count;

  if v_files + v_posts + v_comments + v_accounts > 0 then
    perform private.log_activity(null, 'purge', null, null, null, null,
      jsonb_build_object('file_posts', v_files, 'posts', v_posts, 'comments', v_comments, 'accounts', v_accounts, 'days', v_days));
  end if;
  return jsonb_build_object('file_posts', v_files, 'posts', v_posts, 'comments', v_comments, 'accounts', v_accounts);
end;
$$;
revoke execute on function public.purge_expired(integer) from public, anon, authenticated;
grant execute on function public.purge_expired(integer) to service_role;

grant execute on function private.item_snapshot(text, uuid) to service_role;
grant execute on function private.settle_reports(text, uuid) to service_role;
grant execute on function private.notify_creators(text, text, jsonb) to service_role;
grant execute on function private.drop_kb_for_author(uuid) to service_role;

-- A Verified member pins one of their own posts or files to "From verified
-- voices". Refused if the item carries a notice or a warning.
create or replace function public.pin_my_item(p_board text, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not private.has_role(v_uid, 'verified') then raise exception 'Only Verified members can pin here.'; end if;
  if p_board not in ('file', 'post') then raise exception 'Unknown board.'; end if;
  if private.item_author(p_board, p_item_id) is distinct from v_uid then raise exception 'You can only pin your own items.'; end if;
  if (p_board = 'file' and not exists (select 1 from public.file_posts where id = p_item_id and deleted_at is null))
     or (p_board = 'post' and not exists (select 1 from public.experience_posts where id = p_item_id and deleted_at is null)) then
    raise exception 'That item is not available.';
  end if;
  if exists (select 1 from public.item_notices where item_kind = p_board and item_id = p_item_id) then
    raise exception 'An item with a notice cannot be pinned.';
  end if;
  if exists (select 1 from public.warnings where item_kind = p_board and item_id = p_item_id and undone_at is null) then
    raise exception 'An item that received a warning cannot be pinned.';
  end if;

  insert into public.verified_pins (user_id, board, item_id) values (v_uid, p_board, p_item_id)
  on conflict (user_id, board) do update set item_id = excluded.item_id, pinned_at = now();
end;
$$;

create or replace function public.unpin_my_item(p_board text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.verified_pins where user_id = auth.uid() and board = p_board;
$$;


