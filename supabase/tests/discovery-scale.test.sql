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


insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,tags,live_url,repository_url,repository_key,demo_key,first_published_at)
select ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'00000000-0000-4000-8000-000000000001','900000000000001',decode('01','hex'),'published',
 'Candidate '||n,'Synthetic candidate','Synthetic description',array['ts'],'https://demo.example.com/'||n,'https://github.com/fixture/scale'||n,
 decode(md5('repo'||n),'hex'),decode(md5('demo'||n),'hex'),'2026-12-15T01:00:00Z'::timestamptz+n*interval '1 microsecond' from generate_series(1,500)n;
analyze private.projects;
create function pg_temp.search(cursor jsonb default 'null',snapshot jsonb default 'null') returns jsonb language sql as $$
 select public.list_public_projects(jsonb_build_object('q','Candidate','tag','ts','cursor',cursor,'snapshot',snapshot,'makerGithubId',null,'limit',20));
$$;
create function pg_temp.read_plan() returns jsonb language plpgsql as $$
declare result jsonb;
begin
 execute 'explain (analyze,buffers,format json) select project_id,first_published_at from public.project_listings order by first_published_at desc,project_id desc limit 20' into result;
 return result;
end;$$;
grant execute on function pg_temp.search(jsonb,jsonb),pg_temp.read_plan() to anon;
create temporary table result as select pg_temp.search()as page;
grant select on result to anon;
set local role anon;
select is(jsonb_array_length(pg_temp.search()->'projects'),20,'500-row fixture returns at most twenty listings');
select is(pg_temp.search()#>>'{projects,0,projectId}','30000000-0000-4000-8000-000000000500','microsecond ordering on larger fixture');
select is(pg_temp.search((select page->'nextCursor' from result),(select page->'snapshot' from result))#>>'{projects,0,projectId}','30000000-0000-4000-8000-000000000480','second page excludes the first twenty rows');
select diag('500-row public projection read plan: '||pg_temp.read_plan()::text);
reset role;
update private.projects set visibility='hidden'where id='30000000-0000-4000-8000-000000000500';
set local role anon;
select is(pg_temp.search('null',(select page->'snapshot' from result))#>>'{projects,0,projectId}','30000000-0000-4000-8000-000000000499','larger anchored return rechecks visibility');
reset role;
create function pg_temp.rpc_elapsed()returns numeric language plpgsql as $$
declare started timestamptz:=clock_timestamp();value jsonb;
begin value:=pg_temp.search();return extract(epoch from clock_timestamp()-started)*1000;end;$$;
grant execute on function pg_temp.rpc_elapsed() to anon;
set local role anon;
select ok(pg_temp.rpc_elapsed()<500,'full 500-project feed RPC stays below 500ms, including eligibility and JSON');
select is(jsonb_array_length(pg_temp.search()->'projects'),20,'full RPC returns bounded page after a hidden anchor');
select is(pg_temp.search()#>>'{projects,19,projectId}','30000000-0000-4000-8000-000000000480','full RPC preserves exact last row after anchor removal');
reset role;
update private.accounts set status='suspended'where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role anon;
select is(pg_temp.search()->'projects','[]'::jsonb,'batch feed immediately excludes a suspended maker');
reset role;
update private.accounts set status='active'where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role anon;
select is(pg_temp.search()#>>'{projects,0,projectId}','30000000-0000-4000-8000-000000000499','reinstated maker returns with original hidden project still excluded');
reset role;
select * from finish();
rollback;
