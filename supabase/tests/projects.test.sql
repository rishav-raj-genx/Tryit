begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
grant usage on schema extensions to anon,authenticated;
grant execute on all functions in schema extensions to anon,authenticated;
select no_plan();
create function pg_temp.session_for(subject uuid, session_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',jsonb_build_object('sub',subject,'role','authenticated','exp',extract(epoch from now())::bigint+3600,
    'session_id',session_id,'amr','[{"method":"oauth"}]'::jsonb,'app_metadata','{"provider":"github","providers":["github"]}'::jsonb)::text,true);
end;
$$;
create function pg_temp.fields(suffix text default 'one') returns jsonb language sql as $$
 select jsonb_build_object('title','Fixture','tagline','Try it','description','Synthetic description','tags','["TS","c++"]'::jsonb,
   'liveUrl','https://demo.example.com/'||suffix,'repositoryUrl','https://github.com/fixture/'||suffix||'.git/');
$$;
create function pg_temp.action(operation text,pid uuid,revision integer,fields jsonb default null,rid uuid default gen_random_uuid()) returns jsonb language sql as $$
 select public.mutate_project(jsonb_build_object('action',operation,'projectId',pid,'requestId',rid,'expectedRevision',revision)
   || case when operation in ('create','save') then jsonb_build_object('fields',fields) when operation='publish' then '{"rightsConfirmed":true}'::jsonb when operation='delete' then '{"confirmation":"DELETE"}'::jsonb else '{}'::jsonb end);
$$;
grant execute on function pg_temp.fields(text),pg_temp.action(text,uuid,integer,jsonb,uuid) to authenticated,anon;
insert into auth.users(id,raw_app_meta_data) values
 ('00000000-0000-4000-8000-000000000001','{"provider":"github","providers":["github"]}'),
 ('00000000-0000-4000-8000-000000000002','{"provider":"github","providers":["github"]}');
insert into auth.identities(id,user_id,provider,provider_id,identity_data) values
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','github','900000000000001','{"sub":"900000000000001","user_name":"fixture-maker-a","full_name":"Same name"}'),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002','github','900000000000002','{"sub":"900000000000002","user_name":"fixture-maker-b","full_name":"Same name"}');
insert into auth.sessions(id,user_id,aal) values
 ('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','aal1'),
 ('20000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002','aal1');
do $$begin
 perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');perform public.activate_github_account();
 perform pg_temp.session_for('00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');perform public.activate_github_account();
 perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');
end$$;
select ok(not has_function_privilege('anon','public.mutate_project(jsonb)','EXECUTE'),'guest cannot invoke publication RPC');
select ok(not has_function_privilege('service_role','public.mutate_project(jsonb)','EXECUTE'),'service role has no project mutation grant');
select ok(not has_function_privilege('authenticated','private.verify_project_repository(text,text,uuid,integer)','EXECUTE'),'client cannot invoke verification seam');
select ok(not has_table_privilege('authenticated','private.projects','SELECT'),'project authority private');
select ok(not has_table_privilege('authenticated','private.project_requests','SELECT'),'retry receipts private');
select ok((select bool_and(relrowsecurity) from pg_class where oid in ('private.projects'::regclass,'private.project_requests'::regclass)),'RLS enabled on both authority tables');
select is((select array_agg(column_name::text order by ordinal_position) from information_schema.columns where table_schema='public' and table_name='project_listings'),
 array['project_id','title','tagline','description','tags','live_url','repository_url','first_published_at','maker_github_id','maker_github_username','maker_display_name'],'public projection exact allowlist excludes owner/Auth/status/receipts');
set local role anon;
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',0)$$,'42501',null,'guest direct publish denied');
select throws_ok('select public.list_own_projects()','42501',null,'guest cannot list drafts');
reset role;
set local role authenticated;
select is(pg_temp.action('create','30000000-0000-4000-8000-000000000001',0,'{}')#>>'{state}','draft','active owner saves incomplete private draft');
select is(jsonb_array_length(public.list_own_projects()),1,'owner sees saved draft');
select is((select count(*)::int from public.project_listings),0,'own draft is absent even from owner public projection');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',0)$$,'22023',null,'blank draft cannot publish');
select is(pg_temp.action('save','30000000-0000-4000-8000-000000000001',0,pg_temp.fields())#>>'{revision}','1','owner save increments revision');
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',0,pg_temp.fields())$$,'40001',null,'stale revision rejected');
select is(pg_temp.action('save','30000000-0000-4000-8000-000000000001',1,pg_temp.fields())#>>'{revision}','1','no-op save keeps revision');
select throws_ok($$select public.mutate_project('{"action":"publish","projectId":"30000000-0000-4000-8000-000000000001","requestId":"40000000-0000-4000-8000-000000000001","expectedRevision":1}')$$,'22023',null,'rights confirmation mandatory');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',1)$$,'55000',null,'production verifier denies even complete active owner');
select is(public.get_own_project('30000000-0000-4000-8000-000000000001')->>'state','draft','verification failure preserves saved draft');
select throws_ok($$select public.mutate_project('{"action":"publish","projectId":"30000000-0000-4000-8000-000000000001","requestId":"40000000-0000-4000-8000-000000000001","expectedRevision":1,"rightsConfirmed":true,"repositoryId":"1"}')$$,'22023',null,'caller cannot forge repository evidence');
reset role;
update private.accounts set status='pending' where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',1)$$,'42501',null,'pending direct publish denied');
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',1,pg_temp.fields())$$,'42501',null,'pending draft writes denied');
reset role;
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',1)$$,'42501',null,'suspended direct publish denied');
select throws_ok('select public.list_own_projects()','42501',null,'suspended editor reads denied');
reset role;
update private.accounts set status='active' where auth_user_id='00000000-0000-4000-8000-000000000001';
delete from auth.sessions where id='20000000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',1)$$,'42501',null,'revoked current session cannot publish');
reset role;
insert into auth.sessions(id,user_id,aal) values('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','aal1');
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');end$$;
update private.accounts set role='admin' where auth_user_id='00000000-0000-4000-8000-000000000002';
set local role authenticated;
select is(public.get_own_project('30000000-0000-4000-8000-000000000001'),null::jsonb,'same-name peer/admin cannot discover draft');
select is(jsonb_array_length(public.list_own_projects()),0,'peer list excludes owner draft');
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',1,pg_temp.fields())$$,'42501',null,'admin has no peer edit privilege');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',1)$$,'42501',null,'peer cannot publish another owner draft');
select throws_ok($$select pg_temp.action('delete','30000000-0000-4000-8000-000000000001',1)$$,'42501',null,'peer cannot delete draft');
select throws_ok('select * from private.projects','42501',null,'direct table read denied');
select throws_ok($$update private.projects set visibility='visible'$$,'42501',null,'direct owner or visibility writes denied');
reset role;
-- Test the default-deny RLS layer even if someone accidentally grants base SELECT.
grant usage on schema private to authenticated;
grant select on private.projects,private.project_requests to authenticated;
set local role authenticated;
select is((select count(*)::int from private.projects),0,'RLS independently denies base rows after accidental SELECT grant');
select is((select count(*)::int from private.project_requests),0,'RLS independently denies retry receipts');
reset role;
revoke usage on schema private from authenticated;
revoke select on private.projects,private.project_requests from authenticated;
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');end$$;
select throws_ok(format('select private.project_fields(%L::jsonb)',jsonb_build_object('title',repeat('x',61))),'22023',null,'title 61 denied');
select throws_ok(format('select private.project_fields(%L::jsonb)',jsonb_build_object('tagline',repeat('x',121))),'22023',null,'tagline 121 denied');
select throws_ok(format('select private.project_fields(%L::jsonb)',jsonb_build_object('description',repeat('x',4001))),'22023',null,'description 4001 denied');
select lives_ok(format('select private.project_fields(%L::jsonb)',jsonb_build_object('title',repeat('🚀',60),'tagline',repeat('x',120),'description',repeat('x',4000))),'Unicode/maxima accepted');
select is(private.project_fields(jsonb_build_object('title',U&'e\0301'))#>>'{title}','é','NFC normalized server side');
select throws_ok(format('select private.project_fields(%L::jsonb)',jsonb_build_object('title','text'||chr(1))),'22023',null,'control text denied');
select throws_ok(format('select private.project_fields(%L::jsonb)',jsonb_build_object('description',U&'text\202E')),'22023',null,'bidi format control denied');
select is(private.project_fields('{"title":"<b>Plain</b>"}')->>'title','<b>Plain</b>','HTML-like text kept plain');
select throws_ok($$select private.project_fields('{"title":null}')$$,'22023',null,'null text rejected');
select throws_ok($$select private.project_fields('{"tags":null}')$$,'22023',null,'null tags rejected');
select throws_ok($$select private.project_fields('{"tags":["TS","ts"]}')$$,'22023',null,'canonical duplicate tags rejected');
select throws_ok($$select private.project_fields('{"tags":[1]}')$$,'22023',null,'non-string tag rejected');
select throws_ok($$select private.project_fields('{"tags":["a","b","c","d","e","f"]}')$$,'22023',null,'six tags rejected');
select throws_ok($$select private.project_fields('{"ownerId":"forged"}')$$,'22023',null,'unknown authority fields rejected');
select throws_ok(format('select private.project_fields(%L::jsonb,true)',pg_temp.fields()-key),'22023',null,'publication requires '||key)
 from unnest(array['title','tagline','description','liveUrl','repositoryUrl']) key;
select throws_ok(format('select private.project_url(%L,false)',url),'22023',null,'unsafe demo denied: '||url) from unnest(array[
 'http://demo.example.com','https://localhost','https://foo.local','https://foo.internal','https://127.0.0.1','https://2130706433','https://0x7f000001','https://[::1]',
 'https://user:pass@demo.example.com','https://demo.example.com:8443','https://demo.example.com?token=private','https://demo.example.com#x','https://demo.example.com/%2e',
 'https://demo.example.com/../x','https://demo.example.com/./x',E'https://demo.example.com\\evil',' https://demo.example.com']) url;
select throws_ok(format('select private.project_url(%L,true)',url),'22023',null,'unsafe repo denied: '||url) from unnest(array[
 'https://github.com/a/b/tree/main','https://github.com/a/b?x=1','https://github.com/a/b#x','https://github.com/a/%62','https://github.com/a/../b',
 'https://github.com:443/a/b','https://user@github.com/a/b','https://evil.example.com/a/b','https://github.com/a/.git']) url;
select is(private.project_url('https://GITHUB.com/Fixture/One.git/',true),'https://github.com/fixture/one','canonical repo strips suffix/slash/case');
select is(private.project_url('https://DEMO.example.com:443/',false),'https://demo.example.com','canonical demo root/default port');
-- Transaction-local replacement, absent from migrations and rolled back with all fixtures.
create or replace function private.verify_project_repository(input_url text, expected_repository_id text, project uuid, revision integer)
returns table(repository_id text,canonical_url text,checked_at timestamptz) language sql set search_path='' as $$
 select case when input_url in ('https://github.com/fixture/one','https://github.com/fixture/renamed') then '101'
   when input_url='https://github.com/fixture/wrong' then '202' else '303' end,input_url,clock_timestamp();
$$;
set local role authenticated;
select is(pg_temp.action('publish','30000000-0000-4000-8000-000000000001',1,null,'40000000-0000-4000-8000-000000000010')->>'state','published','fixture-verified owner publishes');
select is(pg_temp.action('publish','30000000-0000-4000-8000-000000000001',1,null,'40000000-0000-4000-8000-000000000010')->>'revision','2','exact lost-reply retry returns same receipt despite old revision');
select throws_ok($$select pg_temp.action('withdraw','30000000-0000-4000-8000-000000000001',2,null,'40000000-0000-4000-8000-000000000010')$$,'22023',null,'request ID cannot be reused for other payload');
select is((select count(*)::int from public.project_listings),1,'published projection visible');
reset role;
create temp table publication_witness as select id,first_published_at,maker_key from private.projects where id='30000000-0000-4000-8000-000000000001';
set local role anon;
select is((select maker_github_id from public.project_listings limit 1),'900000000000001','guest public maker uses GitHub ID, not Auth ID');
reset role;
set local role authenticated;
select is(pg_temp.action('save','30000000-0000-4000-8000-000000000001',2,pg_temp.fields()||'{"title":"Updated"}')->>'revision','3','published text edit valid');
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',3,pg_temp.fields()||'{"title":""}')$$,'22023',null,'published edit cannot become incomplete');
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',3,pg_temp.fields()||'{"liveUrl":"https://other.example.com"}')$$,'22023',null,'different demo cannot inherit reputation');
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',3,pg_temp.fields()||'{"repositoryUrl":"https://github.com/fixture/wrong"}')$$,'55000',null,'different repo ID cannot inherit reputation');
select is(pg_temp.action('save','30000000-0000-4000-8000-000000000001',3,pg_temp.fields()||'{"repositoryUrl":"https://github.com/fixture/renamed"}')->>'revision','4','trusted same-ID rename retains project');
select is(pg_temp.action('create','30000000-0000-4000-8000-000000000002',0,pg_temp.fields()||'{"liveUrl":"https://second.example.com"}')->>'state','draft','duplicate may remain private draft');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000002',0)$$,'23505',null,'canonical repo duplicate denied');
select is(pg_temp.action('create','30000000-0000-4000-8000-000000000004',0,pg_temp.fields('four')||'{"repositoryUrl":"https://github.com/fixture/renamed"}')->>'state','draft','same-ID repo alias remains private draft');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000004',0)$$,'23505',null,'stable repo-ID duplicate denied across different canonical URLs');
select is(pg_temp.action('create','30000000-0000-4000-8000-000000000003',0,pg_temp.fields('three')||'{"liveUrl":"https://demo.example.com/one"}')->>'state','draft','same demo draft allowed');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000003',0)$$,'23505',null,'canonical demo duplicate denied');
select is(pg_temp.action('withdraw','30000000-0000-4000-8000-000000000001',4)->>'state','withdrawn','owner withdraws');
select is((select count(*)::int from public.project_listings),0,'withdrawal removes direct public projection');
select is(pg_temp.action('publish','30000000-0000-4000-8000-000000000001',5)->>'state','published','explicit same-ID republish allowed');
reset role;
select is((select first_published_at from private.projects where id='30000000-0000-4000-8000-000000000001'),(select first_published_at from publication_witness),'edit/rename/republish preserves first publication');
select throws_ok($$update private.projects set first_published_at=clock_timestamp() where id='30000000-0000-4000-8000-000000000001'$$,'42501',null,'first publication immutable even to accidental direct SQL');
select throws_ok($$update private.projects set owner_id='00000000-0000-4000-8000-000000000002' where id='30000000-0000-4000-8000-000000000001'$$,'42501',null,'ownership immutable');
select throws_ok($$update private.projects set maker_github_id='900000000000002' where id='30000000-0000-4000-8000-000000000001'$$,'42501',null,'public maker identity immutable');
update private.projects set visibility='hidden',revision=revision+1 where id='30000000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',6,pg_temp.fields())$$,'42501',null,'owner cannot edit through a newer hide');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',7)$$,'42501',null,'owner cannot publish hidden project');
select is((select count(*)::int from public.project_listings),0,'hidden permalink projection unavailable');
reset role;
update private.projects set visibility='visible',revision=revision+1 where id='30000000-0000-4000-8000-000000000001';
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role anon;
select is((select count(*)::int from public.project_listings),0,'suspended maker removes published project');
reset role;
update private.accounts set status='active' where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$select public.mutate_project('{"action":"delete","projectId":"30000000-0000-4000-8000-000000000001","requestId":"40000000-0000-4000-8000-000000000019","expectedRevision":8}')$$,'22023',null,'delete requires explicit confirmation');
select is(pg_temp.action('delete','30000000-0000-4000-8000-000000000001',8,null,'40000000-0000-4000-8000-000000000020')->>'state','deleted','owner terminal deletion');
select is(pg_temp.action('delete','30000000-0000-4000-8000-000000000001',8,null,'40000000-0000-4000-8000-000000000020')->>'state','deleted','delete lost-reply retry idempotent');
select is(public.get_own_project('30000000-0000-4000-8000-000000000001'),null::jsonb,'deleted content absent from owner editor');
select is((select count(*)::int from public.project_listings),0,'deleted public projection absent');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000001',9)$$,'42501',null,'deleted cannot republish');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000002',0)$$,'23505',null,'deleted reservation prevents repost');
reset role;
select is((select title||description||live_url||repository_url from private.projects where id='30000000-0000-4000-8000-000000000001'),'','delete redacts text/links immediately');
select ok((select repository_key is not null and demo_key is not null and repository_identity_key is not null from private.projects where id='30000000-0000-4000-8000-000000000001'),'minimal restricted duplicate hashes retained');
select is((select first_published_at from private.projects where id='30000000-0000-4000-8000-000000000001'),(select first_published_at from publication_witness),'deletion retains original publication');
set local role authenticated;
select throws_ok($$select pg_temp.action('save','30000000-0000-4000-8000-000000000001',1,pg_temp.fields())$$,'42501',null,'deleted state rejects stale original operations');
reset role;
-- Restore deployment boundary before validating closure and old sessions.
create or replace function private.verify_project_repository(input_url text, expected_repository_id text, project uuid, revision integer)
returns table(repository_id text,canonical_url text,checked_at timestamptz) language plpgsql set search_path='' as $$
begin raise exception using errcode='55000',message='Repository verification is unavailable. Keep this project as a draft.';end;
$$;
set local role authenticated;
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000003',0)$$,'55000',null,'restored production boundary denies publication');
select is(public.close_own_account('CLOSE')->>'closed','true','closure extends to projects');
select throws_ok($$select pg_temp.action('publish','30000000-0000-4000-8000-000000000003',0)$$,'42501',null,'closed/stale session cannot publish');
reset role;
select is((select count(*)::int from private.projects where state<>'deleted'),0,'closure tombstones every owner project');
select is((select count(*)::int from private.project_requests),0,'closure removes all owned retry receipts');
select is((select count(*)::int from private.projects where owner_id is not null or maker_github_id is not null),0,'closure removes raw owner/provider IDs');
select is((select count(*)::int from private.projects where title<>'' or live_url<>'' or repository_url<>''),0,'closure removes draft/public text and links');
select is((select count(*)::int from public.project_listings),0,'closed maker projects remain unavailable');
select * from finish();
rollback;
