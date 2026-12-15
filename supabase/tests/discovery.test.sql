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

-- Privileged synthetic rows exercise discovery without replacing the production verifier.
insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,tags,live_url,repository_url,repository_key,demo_key,first_published_at)
select ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'00000000-0000-4000-8000-000000000001','900000000000001',decode('01','hex'),'published',
 case when n=1 then 'Literal % café' else 'Fixture '||n end,'Try it','Synthetic description',array[case when n=1 then 'c++' else 'ts' end],
 'https://demo.example.com/'||n,'https://github.com/fixture/repo'||n,decode(lpad(to_hex(n),2,'0'),'hex'),decode(lpad(to_hex(n),2,'0'),'hex'),
 '2026-12-15T01:00:00.123456Z'::timestamptz from generate_series(1,4) n;
create function pg_temp.search(q text default '',tag text default '',cursor jsonb default 'null',snapshot jsonb default 'null',maker text default null,page_size integer default 2) returns jsonb language sql as $$
 select public.list_public_projects(jsonb_build_object('q',q,'tag',tag,'cursor',cursor,'snapshot',snapshot,'makerGithubId',maker,'limit',page_size));
$$;
grant execute on function pg_temp.search(text,text,jsonb,jsonb,text,integer) to anon,authenticated;
create temporary table result as select pg_temp.search() as page;
grant select on result to anon;
set local role anon;
select is(jsonb_array_length(pg_temp.search()->'projects'),2,'page size bounded by server');
select is(pg_temp.search()#>>'{projects,0,projectId}','30000000-0000-4000-8000-000000000004','equal-time ID descending tie breaker');
select is(pg_temp.search()#>>'{projects,1,projectId}','30000000-0000-4000-8000-000000000003','second tied ID stable');
select is((pg_temp.search()#>>'{nextCursor,publishedAt}')::timestamptz,'2026-12-15T01:00:00.123456Z'::timestamptz,'cursor retains microseconds');
select is(jsonb_array_length(pg_temp.search('%')->'projects'),1,'percent is literal rather than SQL wildcard');
select is(pg_temp.search('CAFÉ')#>>'{projects,0,title}','Literal % café','Unicode case-insensitive title search');
select is(jsonb_array_length(pg_temp.search('','C++')->'projects'),1,'exact normalized tag search');
select is(jsonb_array_length(pg_temp.search('','t')->'projects'),0,'tag substring is not a match');
select is(jsonb_array_length(pg_temp.search('','','null','null','900000000000002')->'projects'),0,'maker filter uses stable GitHub ID');
select throws_ok($$select pg_temp.search('','','null','null',null,21)$$,'22023',null,'page limit rejects >20');
select throws_ok($$select public.list_public_projects('{"q":"","tag":"","makerGithubId":900000000000001,"cursor":null,"snapshot":null,"limit":1}')$$,'22023',null,'numeric maker ID rejected by typed input contract');
select throws_ok($$select public.list_public_projects('{}')$$,'22023',null,'missing search keys rejected');
select throws_ok($$select public.list_public_projects('{"q":"","tag":"","makerGithubId":null,"cursor":null,"snapshot":null,"limit":1,"ownerId":"x"}')$$,'22023',null,'unknown search keys rejected');
select throws_ok($$select pg_temp.search('','',(select page->'nextCursor' from result))$$,'22023',null,'unanchored cursor rejected');
select is(jsonb_array_length(pg_temp.search('','',(select page->'nextCursor' from result),(select page->'snapshot' from result))->'projects'),2,'second page has remaining tied rows');
select is(pg_temp.search('','',(select page->'nextCursor' from result),(select page->'snapshot' from result))#>>'{projects,0,projectId}','30000000-0000-4000-8000-000000000002','keyset excludes preceding page');
select ok(not (public.get_public_project('30000000-0000-4000-8000-000000000001') ?| array['ownerId','makerKey','revision','requestId','state','visibility']),'public detail omits private authority');
select is(public.get_public_project('30000000-0000-4000-8000-000000000001')->'images','[]'::jsonb,'image-free projects supported');
reset role;
insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at)
values('30000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000001','900000000000001',decode('01','hex'),'published','New insert','New','Synthetic','https://demo.example.com/new','https://github.com/fixture/new',decode('05','hex'),decode('05','hex'),'2026-12-15T02:00:00Z');
set local role anon;
select is(jsonb_array_length(pg_temp.search('','','null',(select page->'snapshot' from result),null,20)->'projects'),4,'snapshot excludes later insert');
select is(jsonb_array_length(pg_temp.search('','','null','null',null,20)->'projects'),5,'fresh search sees later insert');
reset role;
update private.projects set visibility='hidden' where id='30000000-0000-4000-8000-000000000004';
update private.projects set state='withdrawn' where id='30000000-0000-4000-8000-000000000003';
update private.projects set state='deleted' where id='30000000-0000-4000-8000-000000000002';
update private.projects set state='draft' where id='30000000-0000-4000-8000-000000000001';
set local role anon;
select is(jsonb_array_length(pg_temp.search('','','null','null',null,20)->'projects'),1,'hidden withdrawn deleted and draft rows excluded');
select is(public.get_public_project('30000000-0000-4000-8000-000000000004'),null::jsonb,'hidden permalink unavailable');
select is(public.get_public_project('30000000-0000-4000-8000-000000000001'),null::jsonb,'private draft permalink unavailable');
select is(jsonb_array_length(pg_temp.search('','','null',(select page->'snapshot' from result),null,20)->'projects'),0,'anchored return rechecks current visibility');
reset role;
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role anon;
select is(jsonb_array_length(pg_temp.search()->'projects'),0,'suspended maker disappears from feed');
select is(public.get_public_project('30000000-0000-4000-8000-000000000005'),null::jsonb,'suspended maker detail unavailable');
reset role;
select * from finish();
rollback;
