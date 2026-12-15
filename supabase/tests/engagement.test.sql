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
insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,live_url,repository_url,repository_key,demo_key,first_published_at)
values('30000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','900000000000001',decode('01','hex'),'published','Engagement fixture','https://demo.example.com/one','https://github.com/fixture/one',decode('01','hex'),decode('01','hex'),clock_timestamp()-interval '1 day');
create function pg_temp.actor(n integer) returns void language sql as $$select pg_temp.session_for(('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid);$$;
create function pg_temp.vote(wanted boolean,revision integer,rid integer) returns jsonb language sql as $$
select public.set_project_vote(jsonb_build_object('projectId','30000000-0000-4000-8000-000000000001','requestId','40000000-0000-4000-8000-'||lpad(rid::text,12,'0'),'on',wanted,'expectedRevision',revision));$$;
create function pg_temp.summary() returns jsonb language sql as $$select public.get_project_engagement('30000000-0000-4000-8000-000000000001');$$;
grant execute on function pg_temp.session_for(uuid,uuid),pg_temp.actor(integer),pg_temp.vote(boolean,integer,integer),pg_temp.summary() to authenticated,anon;
select is((select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='private' and c.relname in ('vote_pairs','vote_intervals','vote_requests','try_clicks') and c.relrowsecurity),4::bigint,'all engagement tables have RLS');
select ok(not has_table_privilege('authenticated','private.vote_intervals','SELECT,INSERT,UPDATE,DELETE'),'members cannot directly read/write vote facts');
select ok(not has_table_privilege('anon','private.try_clicks','SELECT,INSERT,UPDATE,DELETE'),'guests cannot read/write click facts');
select ok(not has_function_privilege('service_role','private.lock_engagement_target(uuid,boolean)','EXECUTE'),'service role cannot bypass engagement helper');
set local role authenticated;
select throws_ok($$select pg_temp.vote(true,0,1)$$,'42501',null,'maker self-vote denied');
select throws_ok($$select public.record_project_click('30000000-0000-4000-8000-000000000001')$$,'42501',null,'maker earns no click');
select pg_temp.actor(2);
select is(pg_temp.vote(true,0,1)#>>'{ownVote,on}','true','peer sets vote on');
select is(pg_temp.summary()->>'votes','1','one eligible upvote');
select is(pg_temp.vote(true,0,1)#>>'{ownVote,revision}','1','lost-response identical retry returns same state');
select is(pg_temp.vote(true,1,2)#>>'{ownVote,revision}','1','new ON while ON does not increment revision');
select throws_ok($$select pg_temp.vote(false,0,3)$$,'40001',null,'stale pair revision rejected');
select throws_ok($$select pg_temp.vote(false,1,1)$$,'22023',null,'request ID cannot change payload');
select is(pg_temp.summary()->'clicks','null'::jsonb,'peer gets no owner click totals');
select ok(public.record_project_click('30000000-0000-4000-8000-000000000001'),'first peer click inserted');
select ok(not public.record_project_click('30000000-0000-4000-8000-000000000001'),'second peer click not inserted');
select ok(not public.record_project_click('30000000-0000-4000-8000-000000000001'),'third peer click not inserted');
select is(pg_temp.vote(false,1,4)#>>'{ownVote,on}','false','undo closes interval');
select is(pg_temp.vote(false,2,5)#>>'{ownVote,revision}','2','undo twice stays zero');
select is(pg_temp.vote(true,0,1)#>>'{ownVote,on}','false','old ON retry after undo cannot reopen vote');
select is(pg_temp.summary()->>'votes','0','late retry keeps aggregate zero');
select is(pg_temp.vote(true,2,6)#>>'{ownVote,on}','true','new ON appends interval');
reset role;
select is((select count(*) from private.vote_intervals),2::bigint,'undo/recast preserves two intervals');
select is((select count(*) from private.vote_intervals where removed_at is null),1::bigint,'exactly one open interval');
select is((select count(*) from private.try_clicks),1::bigint,'three peer clicks preserve one fact');
select ok((select first_clicked_at<=clock_timestamp() and first_clicked_at>=transaction_timestamp() from private.try_clicks),'click timestamp comes from server');
select ok((select bool_and(cast_at>=transaction_timestamp() and cast_at<=clock_timestamp()) from private.vote_intervals),'cast timestamps come from server');
select is((select count(*) from private.vote_intervals where cast_at<(select removed_at from private.vote_intervals where removed_at is not null) and (removed_at is null or removed_at>=(select removed_at from private.vote_intervals where removed_at is not null))),1::bigint,'actual history answers cutoff exactly at first removal');
select throws_ok($$insert into private.vote_intervals(project_id,voter_id,cast_at) values('30000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',clock_timestamp())$$,'23P01',null,'overlapping open intervals rejected by database');
select throws_ok($$insert into private.vote_intervals(project_id,voter_id,cast_at,removed_at) select project_id,voter_id,cast_at,removed_at from private.vote_intervals where removed_at is not null$$,'23P01',null,'overlapping closed intervals rejected by database');
select throws_ok($$update private.vote_intervals set cast_at=cast_at-interval '1 second'$$,'22023',null,'cast time cannot be rewritten');
select throws_ok($$update private.vote_intervals set removed_at=null where removed_at is not null$$,'22023',null,'closed interval cannot be reopened');
select pg_temp.actor(1);
select is(pg_temp.summary()#>>'{clicks,accounts}','1','only maker gets distinct eligible click count');
select is(pg_temp.summary()#>>'{clicks,dates,0,accounts}','1','owner first-click daily aggregate counts one');
select is(pg_temp.summary()#>>'{clicks,dates,0,date}',(clock_timestamp() at time zone 'Asia/Kolkata')::date::text,'click dates explicitly use IST');
select ok(not(pg_temp.summary()::text ~ '00000000-0000'),'summary exposes no internal actor IDs');
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000002';
select is(pg_temp.summary()->>'votes','0','suspended peer excluded immediately');
select is(pg_temp.summary()#>>'{clicks,accounts}','0','suspended clicker excluded immediately');
select pg_temp.actor(2);
select throws_ok($$select pg_temp.vote(false,3,7)$$,'42501',null,'suspended voter denied undo');
select throws_ok($$select public.record_project_click('30000000-0000-4000-8000-000000000001')$$,'42501',null,'suspended click denied');
select throws_ok($$select pg_temp.summary()$$,'42501',null,'stale restricted session denied private read');
update private.accounts set status='pending' where auth_user_id='00000000-0000-4000-8000-000000000002';
select throws_ok($$select pg_temp.vote(true,3,7)$$,'42501',null,'pending voter denied');
update private.accounts set status='active' where auth_user_id='00000000-0000-4000-8000-000000000002';
select is(pg_temp.summary()->>'votes','1','restoration reevaluates existing vote');
update private.vote_intervals set invalidated=true where removed_at is null;
select is(pg_temp.summary()->>'votes','0','invalidated interval excluded');
select throws_ok($$select pg_temp.vote(true,3,7)$$,'42501',null,'new request cannot resurrect invalidated open interval');
update private.vote_intervals set invalidated=false where removed_at is null;
update private.projects set visibility='hidden';
select is(pg_temp.summary(),null::jsonb,'hidden target returns no engagement');
select throws_ok($$select pg_temp.vote(false,3,7)$$,'42501',null,'hidden target denies vote');
select throws_ok($$select public.record_project_click('30000000-0000-4000-8000-000000000001')$$,'42501',null,'hidden target denies click');
update private.projects set visibility='visible',state='withdrawn';
select throws_ok($$select pg_temp.vote(false,3,7)$$,'42501',null,'withdrawn target denies vote');
update private.projects set state='published';
set local request.jwt.claims='{"role":"anon"}';
set local role anon;
select is(pg_temp.summary()->>'votes','1','guest reads eligible public aggregate');
select is(pg_temp.summary()->'ownVote','null'::jsonb,'guest gets no own state');
select is(pg_temp.summary()->'clicks','null'::jsonb,'guest gets no private click metrics');
select throws_ok($$select pg_temp.vote(true,0,1)$$,'42501',null,'guest cannot vote');
select throws_ok($$select public.record_project_click('30000000-0000-4000-8000-000000000001')$$,'42501',null,'guest cannot log clicks');
select is(current_setting('response.headers')::jsonb->0->>'Cache-Control','no-store','engagement responses forbid shared caching');
reset role;
select pg_temp.actor(2);
select throws_ok($$select public.set_project_vote('{"projectId":"30000000-0000-4000-8000-000000000001","requestId":"40000000-0000-4000-8000-000000000009","on":true,"expectedRevision":3,"cast_at":"2000-01-01"}')$$,'22023',null,'client cast timestamps rejected');
select throws_ok($$select public.set_project_vote('{"projectId":"30000000-0000-4000-8000-000000000001","requestId":"40000000-0000-4000-8000-000000000009","on":"true","expectedRevision":3}')$$,'22023',null,'string boolean rejected');
select throws_ok($$select public.set_project_vote('{"projectId":"30000000-0000-4000-8000-000000000001","requestId":"40000000-0000-4000-8000-000000000009","on":true,"expectedRevision":3.5}')$$,'22023',null,'fractional revision rejected');
select public.close_own_account('CLOSE');
select is((select count(*) from private.vote_intervals),0::bigint,'closure removes actor vote history under privacy workflow');
select is((select count(*) from private.vote_pairs),0::bigint,'closure removes actor pair state');
select is((select count(*) from private.vote_requests),0::bigint,'closure removes actor receipts');
select is((select count(*) from private.try_clicks),0::bigint,'closure removes first-click fact');
select * from finish();
rollback;
