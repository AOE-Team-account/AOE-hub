-- Migration 67: clean bad remembered translations (data cleanup only, Dec 20, 2026).
--
-- The AI sometimes handed a text back unchanged, and that echo was saved forever
-- as method 'same' ("already in this language") even when the text was NOT in the
-- reader's language. Readers of Chinese then kept seeing English comments/posts.
-- The code no longer saves such rows and ignores old ones; this removes them.
--
-- Safe to run more than once (plain DELETEs). No schema change, so schema.sql and
-- supabase/parts/ stay as they are. Nothing else in the database is touched.

-- 1) Rows left over from an old text fingerprint reported on the live site.
delete from public.content_translations
 where source_hash = '840585d986be04ee';

-- 2) "same" rows whose saved source language is a different language from the target
--    (for example source 'en' saved for target 'zh-CN', 'zh-TW' or 'fr').
--    "en" and "en-US" count as the same language; "zh-CN" and "zh-TW" do not.
delete from public.content_translations
 where method = 'same'
   and coalesce(btrim(source_lang), '') <> ''
   and not (
     (case lower(replace(btrim(source_lang), '_', '-')) when 'zh-hans' then 'zh-cn' when 'zh-sg' then 'zh-cn' when 'zh-hant' then 'zh-tw' when 'zh-hk' then 'zh-tw' when 'zh-mo' then 'zh-tw' else lower(replace(btrim(source_lang), '_', '-')) end) = (case lower(replace(btrim(target_lang), '_', '-')) when 'zh-hans' then 'zh-cn' when 'zh-sg' then 'zh-cn' when 'zh-hant' then 'zh-tw' when 'zh-hk' then 'zh-tw' when 'zh-mo' then 'zh-tw' else lower(replace(btrim(target_lang), '_', '-')) end)
     or (
       split_part(lower(btrim(source_lang)), '-', 1) = split_part(lower(btrim(target_lang)), '-', 1)
       and split_part(lower(btrim(source_lang)), '-', 1) <> 'zh'
       and (
         position('-' in replace(btrim(source_lang), '_', '-')) = 0
         or position('-' in replace(btrim(target_lang), '_', '-')) = 0
       )
     )
   );

-- 3) "same" rows with no saved source language, where the original text's script
--    clearly does not fit the target language (Latin text for a Chinese reader,
--    or mostly-Chinese text for a Latin-script reader).
with originals as (
  select 'experience-post'::text as item_type, p.id::text as item_id, f.field, f.txt
    from public.experience_posts p
    cross join lateral (values ('title', p.title), ('body', p.body), ('custom_kind', p.custom_kind)) as f(field, txt)
  union all
  select 'file', fp.id::text, f.field, f.txt
    from public.file_posts fp
    cross join lateral (values ('title', fp.title), ('description', fp.description)) as f(field, txt)
  union all
  select 'comment', c.id::text, 'body',
         coalesce(nullif(btrim(c.body), ''), btrim(regexp_replace(coalesce(c.body_html, ''), '<[^>]+>', ' ', 'g')))
    from public.comments c
),
counted as (
  select o.item_type, o.item_id, o.field,
         length(regexp_replace(o.txt, '[^\u4E00-\u9FFF\u3400-\u4DBF]', '', 'g')) as han,
         length(regexp_replace(o.txt, '[^A-Za-z\u00C0-\u024F]', '', 'g')) as latin
    from originals o
   where o.txt is not null
)
delete from public.content_translations ct
 using counted k
 where ct.method = 'same'
   and coalesce(btrim(ct.source_lang), '') = ''
   and k.item_type = ct.item_type
   and k.item_id = ct.item_id
   and k.field = ct.field
   and (
     (lower(ct.target_lang) like 'zh%' and k.latin > 0 and k.han < 0.1 * (k.han + k.latin))
     or (
       split_part(lower(ct.target_lang), '-', 1) in
         ('en','fr','es','de','pt','it','nl','pl','sv','da','nb','no','fi','tr','vi','id','ms','ro','cs','hu','tl','sw')
       and k.han > 0 and k.han >= 0.5 * (k.han + k.latin)
     )
   );
