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
do $$begin for n in 3..6 loop
 insert into auth.users(id,raw_app_meta_data) values(('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'{"provider":"github","providers":["github"]}');
 insert into auth.identities(id,user_id,provider,provider_id,identity_data) values(gen_random_uuid(),('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'github','90000000000000'||n,jsonb_build_object('sub','90000000000000'||n,'user_name','fixture-peer-'||chr(96+n),'full_name','Same name'));
 insert into auth.sessions(id,user_id,aal) values(('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'aal1');
 perform pg_temp.session_for(('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid);perform public.activate_github_account();
end loop;end$$;
insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,live_url,repository_url,repository_key,demo_key,first_published_at)
select ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'00000000-0000-4000-8000-000000000001','900000000000001',decode('01','hex'),'published','Comments fixture','https://demo.example.com/'||n,'https://github.com/fixture/comments'||n,decode('0'||n,'hex'),decode('0'||n,'hex'),clock_timestamp()-interval '1 day' from generate_series(1,2)n;
create function pg_temp.actor(n integer) returns void language sql as $$select pg_temp.session_for(('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid);$$;
create function pg_temp.mutate(operation text,cid integer,rid integer,revision integer default 0,body text default 'Synthetic plain feedback',parent integer default null,project integer default 1,maker text default null) returns jsonb language sql as $$
 select public.mutate_comment(jsonb_build_object('action',operation,'projectId','30000000-0000-4000-8000-'||lpad(project::text,12,'0'),'commentId','60000000-0000-4000-8000-'||lpad(cid::text,12,'0'),'requestId','70000000-0000-4000-8000-'||lpad(rid::text,12,'0'),'expectedRevision',revision)
 ||case when operation in ('create','edit') then jsonb_build_object('body',body,'makerUsername',maker) else '{}'::jsonb end
 ||case when operation='create' then jsonb_build_object('parentId',case when parent is null then null else '60000000-0000-4000-8000-'||lpad(parent::text,12,'0') end) else '{}'::jsonb end);
$$;
create function pg_temp.page() returns jsonb language sql as $$select public.list_project_comments('{"projectId":"30000000-0000-4000-8000-000000000001","cursor":null}');$$;
grant execute on function pg_temp.session_for(uuid,uuid),pg_temp.actor(integer),pg_temp.mutate(text,integer,integer,integer,text,integer,integer,text),pg_temp.page() to anon,authenticated;
create function pg_temp.evidence() returns jsonb language sql as $$select public.get_project_engagement('30000000-0000-4000-8000-000000000001');$$;
create function pg_temp.vote(on_state boolean,revision integer,rid integer) returns jsonb language sql as $$select public.set_project_vote(jsonb_build_object('projectId','30000000-0000-4000-8000-000000000001','on',on_state,'expectedRevision',revision,'requestId','40000000-0000-4000-8000-'||lpad(rid::text,12,'0')));$$;
grant execute on function pg_temp.evidence(),pg_temp.vote(boolean,integer,integer) to authenticated,anon;
select pg_temp.actor(1);
set local role authenticated;
select throws_ok($$select pg_temp.vote(true,0,1)$$,'42501',null,'Product maker direct self vote denied');
select throws_ok($$select public.record_project_click('30000000-0000-4000-8000-000000000001')$$,'42501',null,'Product maker direct click earns zero');
reset role;
set local role anon;
select throws_ok($$select public.record_project_click('30000000-0000-4000-8000-000000000001')$$,'42501',null,'Product guest direct click earns zero');
reset role;
select pg_temp.actor(2);
set local role authenticated;
select pg_temp.vote(true,0,2);
select pg_temp.vote(true,0,2);
select is(pg_temp.evidence()->>'votes','1','duplicate ON yields one upvote');
select pg_temp.vote(false,1,3);
select pg_temp.vote(false,2,4);
select is(pg_temp.evidence()->>'votes','0','undo twice yields zero');
select pg_temp.vote(true,2,5);
select ok(public.record_project_click('30000000-0000-4000-8000-000000000001'),'first peer click accepted');
select ok(not public.record_project_click('30000000-0000-4000-8000-000000000001'),'second peer click deduplicated');
select ok(not public.record_project_click('30000000-0000-4000-8000-000000000001'),'third peer click deduplicated');
select pg_temp.mutate('create',1,1,0,'@fixture-maker-a the timetable overlaps on my phone at 320 px.');
select pg_temp.mutate('create',1,1,0,'@fixture-maker-a the timetable overlaps on my phone at 320 px.');
select pg_temp.mutate('create',2,2,0,'Second observation from the same account.');
select is(pg_temp.evidence()->>'feedbackContributors','1','two comments and one exact retry count one author');
reset role;
select is((select count(*) from private.try_clicks),1::bigint,'three clicks store one private first fact');
select is((select count(*) from private.comments),2::bigint,'retry stores no duplicate comment');
select is((select count(*) from private.notifications),2::bigint,'two distinct feedback events produce two maker notices');
select pg_temp.actor(1);
set local role authenticated;
select is(pg_temp.evidence()#>>'{clicks,accounts}','1','maker count equals one raw first fact');
select is(jsonb_array_length(pg_temp.evidence()#>'{clicks,dates}'),1,'maker sees server first-click date bucket');
select pg_temp.mutate('create',3,3,0,'Maker answer @fixture-maker-b @fixture-maker-b',1);
select pg_temp.mutate('create',3,3,0,'Maker answer @fixture-maker-b @fixture-maker-b',1);
select is(pg_temp.evidence()->>'feedbackContributors','1','maker reply adds zero contributors');
reset role;
select is((select count(*) from private.notifications where recipient_id='00000000-0000-4000-8000-000000000002'),1::bigint,'repeated mention reply and retry produce one notice');
select is((select reasons from private.notifications where recipient_id='00000000-0000-4000-8000-000000000002'),array['mention','reply'],'reply and mention reasons merge');
select pg_temp.actor(2);
set local role authenticated;
select pg_temp.mutate('edit',2,4,0,'Edited observation.');
select is(pg_temp.evidence()->>'feedbackContributors','1','editing does not add an author');
reset role;
select is((select count(*) from private.notifications),3::bigint,'ordinary edit creates no extra notice');
select pg_temp.actor(2);
set local role authenticated;
select public.close_own_account('CLOSE');
reset role;
select pg_temp.actor(1);
set local role authenticated;
select is(pg_temp.evidence()->>'votes','0','removed voter contributes zero');
select is(pg_temp.evidence()#>>'{clicks,accounts}','0','removed clicker contributes zero');
select is(pg_temp.evidence()->>'feedbackContributors','0','removed feedback author contributes zero');
select is(jsonb_array_length(pg_temp.page()->'roots'),0,'removed parent suppresses maker reply');
select is((public.get_inbox_unread()->>'unread')::integer,0,'removed sender suppresses inbox credit');
reset role;
select is((select count(*) from private.try_clicks)+(select count(*) from private.vote_pairs)+(select count(*) from private.notifications),0::bigint,'closure removes private audience and notice facts');
select ok(not exists(select 1 from private.comments where author_id='00000000-0000-4000-8000-000000000002' or body in ('Edited observation.','@fixture-maker-a the timetable overlaps on my phone at 320 px.')),'removed author identity and bodies redacted');
select pg_temp.actor(2);
set local role authenticated;
select throws_ok($$select public.list_inbox('{"cursor":null}')$$,'42501',null,'closed session cannot read old inbox');
reset role;
select * from finish();
rollback;
