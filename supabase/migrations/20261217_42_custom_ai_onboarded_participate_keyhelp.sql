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
