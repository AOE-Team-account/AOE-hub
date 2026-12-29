-- Functional checks for migration 72. TEST database only; everything is rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
begin;
create function pg_temp.ok(c boolean, m text) returns void language plpgsql as $$ begin if c is not true then raise exception 'FAILED: %', m; end if; raise notice 'ok: %', m; end $$;
create function pg_temp.no(s text, m text) returns void language plpgsql as $$
begin
  begin execute s; exception when others then raise notice 'ok (refused): % [%]', m, sqlerrm; return; end;
  raise exception 'FAILED, was allowed: %', m;
end $$;
grant execute on function pg_temp.ok(boolean, text), pg_temp.no(text, text) to public;
insert into auth.users (id, email, raw_user_meta_data) values
  ('72000000-0000-4000-8000-00000000000a', 'm72-0a@example.com', '{"name":"M0a","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('72000000-0000-4000-8000-00000000000b', 'm72-0b@example.com', '{"name":"M0b","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('72000000-0000-4000-8000-00000000000c', 'm72-0c@example.com', '{"name":"M0c","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('72000000-0000-4000-8000-00000000000d', 'm72-0d@example.com', '{"name":"M0d","accepted_terms":true,"birth_month":1,"birth_year":1990}');
update public.profiles set created_at = now() - interval '30 days' where id in ('72000000-0000-4000-8000-00000000000a', '72000000-0000-4000-8000-00000000000c', '72000000-0000-4000-8000-00000000000d');
insert into public.user_roles (user_id, role) values ('72000000-0000-4000-8000-00000000000c', 'creator');
insert into public.file_posts (id, author_id, title, description, section, media_type, authorship, upload_status) values
  ('72000000-0000-4000-8000-0000000000e1', '72000000-0000-4000-8000-00000000000a', 'T', 'D', 'books', 'document', 'original', 'uploading'),
  ('72000000-0000-4000-8000-0000000000e2', '72000000-0000-4000-8000-00000000000a', 'T', 'D', 'other', 'code', 'original', 'ready'),
  ('72000000-0000-4000-8000-0000000000e3', '72000000-0000-4000-8000-00000000000c', 'T', 'D', 'curriculum', 'document', 'original', 'uploading'),
  ('72000000-0000-4000-8000-0000000000e4', '72000000-0000-4000-8000-00000000000d', 'T', 'D', 'other', 'skill', 'original', 'ready');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select pg_temp.ok(((public.get_upload_max_file('72000000-0000-4000-8000-00000000000a')->>'normal')::bigint = 536870912), 'default limit is 512 MB');
insert into public.file_assets (file_post_id, label, id, final_backend, final_key, scan_status, size_bytes) values ('72000000-0000-4000-8000-0000000000e1', 'x', '72000000-0000-4000-8000-0000000000a1', 'b2', 'k/a.pdf', 'uploading', 536870912);
select pg_temp.ok((public.b2_bytes_in_use() >= 536870912), 'b2 usage counts waiting uploads');
select pg_temp.no($q$insert into public.file_assets (file_post_id, label, final_backend, scan_status, size_bytes) values ('72000000-0000-4000-8000-0000000000e1', 'x', 'b2', 'uploading', 536870913)$q$, 'over 512 MB');
select pg_temp.no($q$insert into public.file_assets (file_post_id, label, final_backend, scan_status) values ('72000000-0000-4000-8000-0000000000e1', 'x', 'r2', 'uploading')$q$, 'r2 without curriculum');
select pg_temp.no($q$insert into public.file_assets (file_post_id, label, final_backend, scan_status) values ('72000000-0000-4000-8000-0000000000e1', 'x', 'internet-archive', 'uploading')$q$, 'new Internet Archive upload');
select pg_temp.no($q$insert into public.file_assets (file_post_id, label, final_backend, scan_status) values ('72000000-0000-4000-8000-0000000000e2', 'x', 'b2', 'uploading')$q$, 'file for code');
insert into public.file_assets (file_post_id, label, storage_backend, storage_path, scan_status) values ('72000000-0000-4000-8000-0000000000e1', 'x', 'internet-archive', 'old', 'clean');
select pg_temp.no($q$update public.file_posts set aoe_curriculum = true where id = '72000000-0000-4000-8000-0000000000e3'$q$, 'direct curriculum change');
select pg_temp.ok((not has_column_privilege('authenticated', 'public.file_posts', 'aoe_curriculum', 'select') and has_column_privilege('anon', 'public.file_assets', 'link_status', 'select')), 'column grants');
select pg_temp.ok((not has_function_privilege('authenticated', 'public.claim_member_link_site(uuid,text,text)', 'execute') and not has_function_privilege('authenticated', 'public.record_link_check(uuid,text)', 'execute')), 'server-only functions');
select pg_temp.ok(((select count(*) from public.approved_link_hosts where host in ('youtube.com','youtu.be') and active) = 2), 'YouTube approved');
select public.sync_blocked_links_feed_entries('urlhaus', array['github.com','bad-m72.example.net'], array['https://github.com/Evil/payload.exe']);
select pg_temp.ok((public.blocked_link_check('https://github.com/good/repo') is null and public.blocked_link_check('https://github.com/evil/payload.exe') is not null and public.blocked_link_check('https://bad-m72.example.net/x') is not null), 'feed blocks only the exact URL on approved sites');
select pg_temp.ok((public.claim_member_link_site('72000000-0000-4000-8000-00000000000b', 'mysite-m72.org', 'ok')->>'code' = 'site-too-new'), 'account under 7 days refused');
select pg_temp.ok((public.claim_member_link_site('72000000-0000-4000-8000-00000000000a', 'bit.ly', 'ok')->>'ok' = 'false'), 'shortener refused');
select pg_temp.ok((public.claim_member_link_site('72000000-0000-4000-8000-00000000000a', 'www.mygarden-m72.org', 'ok')->>'status' = 'active'), 'site claimed');
select pg_temp.ok((public.claim_member_link_site('72000000-0000-4000-8000-00000000000a', 'wait-m72.org', 'pending')->>'status' = 'pending'), 'unchecked site waits');
select pg_temp.ok((public.claim_member_link_site('72000000-0000-4000-8000-00000000000a', 'three-m72.org', 'ok')->>'ok' = 'true' and public.claim_member_link_site('72000000-0000-4000-8000-00000000000a', 'four-m72.org', 'ok')->>'code' = 'site-limit'), 'three sites at most');
insert into public.file_assets (file_post_id, label, id, is_link, link_url, link_host, scan_status, member_site_id) values ('72000000-0000-4000-8000-0000000000e2', 'x', '72000000-0000-4000-8000-0000000000b1', true, 'https://www.mygarden-m72.org/a', 'www.mygarden-m72.org', 'clean', (select id from public.member_link_sites where host = 'mygarden-m72.org'));
insert into public.file_assets (file_post_id, label, id, is_link, link_url, link_host, scan_status, member_site_id) values ('72000000-0000-4000-8000-0000000000e2', 'x', '72000000-0000-4000-8000-0000000000b2', true, 'https://wait-m72.org/a', 'wait-m72.org', 'clean', (select id from public.member_link_sites where host = 'wait-m72.org'));
insert into public.file_assets (file_post_id, label, id, is_link, link_url, link_host, scan_status, member_site_id) values ('72000000-0000-4000-8000-0000000000e2', 'x', '72000000-0000-4000-8000-0000000000b3', true, 'https://github.com/a', 'github.com', 'clean', null);
select pg_temp.no($q$insert into public.file_assets (file_post_id, label, id, is_link, link_url, link_host, scan_status, member_site_id) values ('72000000-0000-4000-8000-0000000000e4', 'x', '72000000-0000-4000-8000-0000000000b4', true, 'https://mygarden-m72.org/a', 'mygarden-m72.org', 'clean', (select id from public.member_link_sites where host = 'mygarden-m72.org'))$q$, 'another member site');
select pg_temp.ok(((select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b2') = 'pending'), 'pending link');
select public.record_member_site_check((select id from public.member_link_sites where host = 'wait-m72.org'), 'ok');
select public.record_link_check('72000000-0000-4000-8000-0000000000b2', 'ok');
select pg_temp.ok(((select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b2') = 'ok'), 'pending link cleared');
select public.send_member_sites_digest();
select pg_temp.ok((exists (select 1 from public.notifications where user_id = '72000000-0000-4000-8000-00000000000c' and kind = 'member-sites-digest') and public.send_member_sites_digest() = 0), 'daily digest once');
insert into public.reports (id, reported_by, target_type, target_id, reason) values ('72000000-0000-4000-8000-0000000000d1', '72000000-0000-4000-8000-00000000000d', 'file', '72000000-0000-4000-8000-0000000000e2', 'scam');
select pg_temp.ok(((select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b1') = 'hidden/reported' and (select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b3') = 'ok'), 'reported member link held');
update public.reports set status = 'dismissed' where id = '72000000-0000-4000-8000-0000000000d1';
select pg_temp.ok(((select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b1') = 'ok'), 'hold released');
select public.record_member_site_check((select id from public.member_link_sites where host = 'wait-m72.org'), 'blocked');
select pg_temp.ok(((select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b2') = 'hidden/dns'), 'unsafe site hidden');
insert into public.blocked_links (pattern, kind, reason) values ('github.com/a', 'url', 'test');
select pg_temp.ok((exists (select 1 from public.blocked_posted_links() where asset_id = '72000000-0000-4000-8000-0000000000b3')), 'blocked posted links found');
update public.file_posts set upload_status = 'ready' where id = '72000000-0000-4000-8000-0000000000e1';
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_temp.ok(((select count(link_status) from public.file_assets where id = '72000000-0000-4000-8000-0000000000b1') = 1 and not exists (select 1 from public.file_assets where id = '72000000-0000-4000-8000-0000000000b2')), 'visitors see only cleared links');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"72000000-0000-4000-8000-00000000000d","session_id":"72000000-0000-4000-8000-0000000000f0","aal":"aal2"}', true);
select pg_temp.no($q$select public.remove_member_link_site(gen_random_uuid())$q$, 'member cannot remove sites');
select pg_temp.no($q$select public.set_aoe_curriculum('72000000-0000-4000-8000-0000000000e3', true)$q$, 'member cannot set curriculum');
select pg_temp.ok((not exists (select 1 from public.member_link_sites)), 'other members sites are private');
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"72000000-0000-4000-8000-00000000000c","session_id":"72000000-0000-4000-8000-0000000000f0","aal":"aal2"}', true);
select pg_temp.no($q$select public.set_aoe_curriculum('72000000-0000-4000-8000-0000000000e3', true)$q$, 'locked Creator cannot set curriculum');
reset role;
insert into public.creator_sessions (session_id, user_id, via) values ('72000000-0000-4000-8000-0000000000f0', '72000000-0000-4000-8000-00000000000c', 'code');
set local role authenticated;
select pg_temp.ok((public.set_aoe_curriculum('72000000-0000-4000-8000-0000000000e3', true)), 'unlocked Creator sets curriculum');
select pg_temp.no($q$select public.set_hub_setting('upload_max_file_bytes', '600000000')$q$, 'setting over 512 MB');
select pg_temp.no($q$select public.set_member_one_time_max('72000000-0000-4000-8000-00000000000a', 600000000)$q$, 'lift over 512 MB');
select public.set_hub_setting('upload_max_file_bytes', '268435456');
select public.set_member_one_time_max('72000000-0000-4000-8000-00000000000a', 536870912);
select pg_temp.no($q$select public.add_link_host('https://www.r2.dev/', 'x')$q$, 'shared host r2.dev');
select pg_temp.no($q$select public.add_link_host('pages.dev', 'x')$q$, 'shared host pages.dev');
select public.add_link_host('someone-m72.pages.dev', 'x');
select pg_temp.ok(((select count(*) from public.list_member_link_sites()) >= 3), 'staff lists sites');
select public.remove_member_link_site(id) from public.list_member_link_sites() where host = 'mygarden-m72.org';
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"72000000-0000-4000-8000-00000000000a","session_id":"72000000-0000-4000-8000-0000000000f0","aal":"aal2"}', true);
select pg_temp.ok((exists (select 1 from public.file_assets where id = '72000000-0000-4000-8000-0000000000b1')), 'author still sees hidden link');
select public.drop_my_link_site((select id from public.member_link_sites where host = 'three-m72.org'));
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select pg_temp.ok(((select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b1') = 'hidden/removed' and public.claim_member_link_site('72000000-0000-4000-8000-00000000000a', 'mygarden-m72.org', 'ok')->>'ok' = 'false'), 'removed site stays removed');
insert into public.file_assets (file_post_id, label, final_backend, scan_status, size_bytes) values ('72000000-0000-4000-8000-0000000000e3', 'x', 'r2', 'uploading', 10);
select public.notify_creators_server('test', 'storage-warning');
select public.record_link_check('72000000-0000-4000-8000-0000000000b1', 'ok');
select pg_temp.ok(((select link_status || coalesce('/' || link_hidden_reason, '') from public.file_assets where id = '72000000-0000-4000-8000-0000000000b1') = 'hidden/removed'), 'removed link stays hidden');
rollback;
\o
\echo MIGRATION 72 CHECKS PASSED
