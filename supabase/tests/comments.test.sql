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
select is((select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='private' and c.relname in ('comments','comment_events','comment_requests','comment_mentions','comment_event_mentions') and c.relrowsecurity),5::bigint,'all comment authority tables have RLS');
select ok(not has_table_privilege('authenticated','private.comments','SELECT,INSERT,UPDATE,DELETE'),'direct comment directory/write denied');
select ok(not has_table_privilege('authenticated','private.comment_mentions','SELECT,INSERT,UPDATE,DELETE'),'private recipient bindings denied');
select ok(not has_function_privilege('authenticated','private.comment_names(text)','EXECUTE'),'private resolver helper not callable');
select is(private.comment_names('@Fixture-Maker-A, @fixture-maker-a @fixture-peer-c!'),array['fixture-maker-a','fixture-peer-c'],'case-normalized punctuation and duplicate names');
select is(private.comment_names('fixture-maker-a x@fixture-maker-a.com https://example.com/#@fixture-peer-c #@fixture-peer-c @fixture-peer-c@example.com'),array[]::text[],'raw strings email and URL fragments are not mention tokens');
select is(private.comment_names('@'||repeat('a',40)),array[]::text[],'overlong names never partially match');
select pg_temp.actor(2);
set local role authenticated;
select is(pg_temp.mutate('create',1,1,0,'<script>window.bad=true</script>')->>'revision','0','peer creates bounded plain-text root');
select is(pg_temp.mutate('create',1,1,0,'<script>window.bad=true</script>')->>'revision','0','lost create response retry returns one identity');
select is(pg_temp.page()->>'contributors','1','one distinct non-owner contributor');
select is(pg_temp.page()#>>'{roots,0,body}','<script>window.bad=true</script>','body is plain text, not executed/rewritten HTML');
select is(pg_temp.page()#>>'{roots,0,canEdit}','true','current author may edit');
select throws_ok($$select pg_temp.mutate('create',1,1,0,'changed retry')$$,'22023',null,'request ID cannot change body');
select lives_ok($$select pg_temp.mutate('create',2,2)$$,'second comment from same peer accepted');
select is(pg_temp.page()->>'contributors','1','two comments by one peer still one contributor');
select pg_temp.actor(1);
select lives_ok($$select pg_temp.mutate('create',3,3,0,'Maker answer',1)$$,'maker can reply');
select is(pg_temp.page()->>'contributors','1','maker reply adds zero contributors');
select throws_ok($$select pg_temp.mutate('edit',1,4,0,'forged')$$,'42501',null,'maker cannot edit peer feedback');
select pg_temp.actor(3);
select lives_ok($$select pg_temp.mutate('create',4,4,0,'Peer reply',1)$$,'another member can reply');
select is(pg_temp.page()->>'contributors','2','non-owner reply contributes once');
select throws_ok($$select pg_temp.mutate('create',5,5,0,'nested',4)$$,'22023',null,'reply to a reply denied');
select throws_ok($$select pg_temp.mutate('create',5,5,0,'wrong project',1,2)$$,'22023',null,'cross-project reply denied');
select pg_temp.actor(2);
select is(pg_temp.mutate('edit',1,5,0,'Updated plain feedback')->>'revision','1','author edits with revision');
select throws_ok($$select pg_temp.mutate('edit',1,6,0,'stale')$$,'40001',null,'stale edit denied');
select throws_ok($$select pg_temp.mutate('create',5,6,0,repeat('x',2001))$$,'22023',null,'body over 2000 characters denied');
select throws_ok($$select pg_temp.mutate('create',5,6,0,'   ')$$,'22023',null,'blank feedback denied');
select throws_ok($$select pg_temp.mutate('create',5,6,0,E'bad\x01text')$$,'22023',null,'control bytes denied');
select throws_ok($$select pg_temp.mutate('create',5,6,0,'@one @two @three @four')$$,'22023',null,'more than three distinct names denied');
select throws_ok($$select pg_temp.mutate('create',5,6,0,'@fixture-maker-a',null,1,'stale-maker')$$,'40001',null,'stale maker shortcut cannot tag a reassigned username');
select lives_ok($$select pg_temp.mutate('create',5,6,0,'@FIXTURE-MAKER-A @fixture-maker-a @fixture-peer-c @unknown',null,1,'fixture-maker-a')$$,'three distinct mention names accepted including unresolved name');
reset role;
select is((select count(*) from private.comment_mentions where comment_id='60000000-0000-4000-8000-000000000005'),3::bigint,'repeated mention saved once per normalized name');
select is((select count(*) from private.comment_event_mentions),2::bigint,'only registered stable recipients become event edges');
select is((select recipient_id from private.comment_mentions where username='fixture-peer-c'),'00000000-0000-4000-8000-000000000003'::uuid,'recipient is internal stable account, not display name');
update private.comment_requests set created_at=clock_timestamp()-interval '2 hours';
set local role authenticated;
select is(pg_temp.mutate('edit',5,7,0,'@FIXTURE-MAKER-A @fixture-maker-a @fixture-peer-c @unknown more')->>'revision','1','author edit accepted');
reset role;
select is((select count(*) from private.comment_event_mentions),2::bigint,'unchanged recipients get no new mention event on edit');
update auth.identities set identity_data=identity_data||'{"user_name":"fixture-renamed-c"}'::jsonb where user_id='00000000-0000-4000-8000-000000000003';
select pg_temp.actor(3);select public.activate_github_account();select pg_temp.actor(2);
select lives_ok($$select pg_temp.mutate('edit',5,8,1,'@fixture-maker-a @fixture-peer-c @unknown after rename')$$,'edit after recipient rename succeeds');
select is((select recipient_id from private.comment_mentions where username='fixture-peer-c'),'00000000-0000-4000-8000-000000000003'::uuid,'stored mention survives rename');
update auth.identities set identity_data=identity_data||'{"user_name":"fixture-peer-c"}'::jsonb where user_id='00000000-0000-4000-8000-000000000004';
select pg_temp.actor(4);select public.activate_github_account();select pg_temp.actor(2);
select lives_ok($$select pg_temp.mutate('edit',5,9,2,'@fixture-maker-a @fixture-peer-c @unknown after reassignment')$$,'editing a stored mention after reassignment does not resolve again');
select is((select recipient_id from private.comment_mentions where comment_id='60000000-0000-4000-8000-000000000005' and username='fixture-peer-c'),'00000000-0000-4000-8000-000000000003'::uuid,'old mention never transfers to new username holder');
select lives_ok($$select pg_temp.mutate('create',6,10,0,'@fixture-peer-c new feedback')$$,'new comment resolves current holder');
select is((select recipient_id from private.comment_mentions where comment_id='60000000-0000-4000-8000-000000000006'),'00000000-0000-4000-8000-000000000004'::uuid,'new mention resolves current trusted holder');
select throws_ok($$update private.comment_mentions set recipient_id='00000000-0000-4000-8000-000000000004' where comment_id='60000000-0000-4000-8000-000000000005' and username='fixture-peer-c'$$,'22023',null,'database forbids stored recipient transfer');
update auth.identities set identity_data=identity_data||'{"user_name":"fixture-renamed-c"}'::jsonb where user_id='00000000-0000-4000-8000-000000000004';
select pg_temp.actor(4);
select throws_ok($$select public.activate_github_account()$$,'42501',null,'ambiguous current username activation denied');
select pg_temp.actor(2);
select lives_ok($$select pg_temp.mutate('create',7,11,0,'@fixture-renamed-c ambiguous')$$,'ambiguous token remains harmless plain text');
select is((select recipient_id from private.comment_mentions where comment_id='60000000-0000-4000-8000-000000000007'),null::uuid,'ambiguous username has no recipient');
update auth.identities set identity_data=identity_data||'{"user_name":"fixture-peer-c"}'::jsonb where user_id='00000000-0000-4000-8000-000000000004';
select pg_temp.actor(4);select public.activate_github_account();select pg_temp.actor(2);
update private.comment_requests set created_at=clock_timestamp()-interval '2 hours';
select lives_ok($$select pg_temp.mutate('create',8,12,0,'raw fixture-maker-a email@fixture-maker-a.com https://example.com/#@fixture-maker-a')$$,'emails URLs and raw names are saved only as text');
select is((select count(*) from private.comment_event_mentions m join private.comment_events e on e.id=m.event_id where e.comment_id='60000000-0000-4000-8000-000000000008'),0::bigint,'email URL raw string produces zero mention edges');
update auth.identities set identity_data=identity_data||'{"user_name":"unknown"}'::jsonb where user_id='00000000-0000-4000-8000-000000000005';
select pg_temp.actor(5);select public.activate_github_account();select pg_temp.actor(2);
select lives_ok($$select pg_temp.mutate('edit',5,13,3,'@fixture-peer-c @unknown now registered')$$,'unknown retained mention does not retroactively resolve');
select is((select recipient_id from private.comment_mentions where comment_id='60000000-0000-4000-8000-000000000005' and username='unknown'),null::uuid,'unresolved binding remains unbound in the saved comment');
update private.comments set visibility='hidden' where id='60000000-0000-4000-8000-000000000001';
select ok(not(pg_temp.page()::text like '%Peer reply%'),'hidden root suppresses reply body');
select throws_ok($$select pg_temp.mutate('create',9,14,0,'hidden reply',1)$$,'42501',null,'hidden root denies reply');
update private.comments set visibility='visible' where id='60000000-0000-4000-8000-000000000001';
select lives_ok($$select pg_temp.mutate('delete',1,15,1)$$,'author deletes own root');
select ok(not(pg_temp.page()::text like '%Peer reply%'),'deleted root suppresses reply body');
select throws_ok($$select pg_temp.mutate('edit',1,16,2,'resurrect')$$,'42501',null,'deleted root cannot be edited back');
select throws_ok($$select pg_temp.mutate('create',9,16,0,'deleted reply',1)$$,'42501',null,'deleted parent denies reply');
select is(public.get_project_engagement('30000000-0000-4000-8000-000000000001')->>'feedbackContributors','1','orphan non-owner reply no longer contributes');
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000002';
select pg_temp.actor(2);
select throws_ok($$select pg_temp.mutate('create',9,16)$$,'42501',null,'suspended author denied');
update private.accounts set status='pending' where auth_user_id='00000000-0000-4000-8000-000000000002';
select throws_ok($$select pg_temp.mutate('create',9,16)$$,'42501',null,'pending author denied');
update private.accounts set status='active' where auth_user_id='00000000-0000-4000-8000-000000000002';
set local request.jwt.claims='{"role":"anon"}';set local role anon;
select ok(not(pg_temp.page()::text like '%"canEdit": true%'),'guest has no author controls');
select throws_ok($$select pg_temp.mutate('create',9,16)$$,'42501',null,'guest cannot create feedback');
select is(current_setting('response.headers')::jsonb->0->>'Cache-Control','no-store','comment pages are not cacheable');
reset role;
select pg_temp.actor(2);
update private.comment_requests set created_at=clock_timestamp()-interval '2 hours';
insert into private.comment_requests(actor_id,request_id,project_id,comment_id,input_hash)
select '00000000-0000-4000-8000-000000000002',gen_random_uuid(),'30000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002',decode('00','hex') from generate_series(1,10);
select throws_ok($$select pg_temp.mutate('create',9,16)$$,'54000',null,'server mutation limit rejects the eleventh new request');
select lives_ok($$select pg_temp.mutate('create',2,2)$$,'accepted retry bypasses new request rate charge');
update private.comment_requests set created_at=clock_timestamp()-interval '2 hours';
update private.comment_events set created_at=clock_timestamp()-interval '2 hours';
with seeded as(insert into private.comment_events(comment_id,project_id,actor_id,kind) select '60000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','edited' from generate_series(1,30) returning id)
insert into private.comment_event_mentions select id,'00000000-0000-4000-8000-000000000003' from seeded;
select throws_ok($$select pg_temp.mutate('create',9,16,0,'@fixture-maker-a exceeds hourly fanout')$$,'P0502',null,'server fanout limit is transactional');
select is((select count(*) from private.comments where id='60000000-0000-4000-8000-000000000009'),0::bigint,'fanout rejection leaves no partial feedback');
update private.comment_events set created_at=clock_timestamp()-interval '2 hours';
insert into private.comments(id,project_id,author_id,parent_id,body) select gen_random_uuid(),'30000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','60000000-0000-4000-8000-000000000002','Bounded reply fixture' from generate_series(1,20);
select throws_ok($$select pg_temp.mutate('create',9,16,0,'over thread limit',2)$$,'P0501',null,'twenty-first live reply denied');
select ok(jsonb_array_length(pg_temp.page()->'roots')<=5,'root page bounded to five');
update private.projects set visibility='hidden' where id='30000000-0000-4000-8000-000000000001';
select is(pg_temp.page(),null::jsonb,'hidden project has no feedback read');
select throws_ok($$select pg_temp.mutate('create',9,16)$$,'42501',null,'hidden project rejects feedback');
update private.projects set visibility='visible' where id='30000000-0000-4000-8000-000000000001';
select pg_temp.actor(3);select public.close_own_account('CLOSE');
select is((select count(*) from private.comments where author_id='00000000-0000-4000-8000-000000000003'),0::bigint,'closure removes author identity from comments');
select is((select count(*) from private.comment_mentions where recipient_id='00000000-0000-4000-8000-000000000003'),0::bigint,'closure redacts stored recipient');
select is((select count(*) from private.comment_event_mentions where recipient_id='00000000-0000-4000-8000-000000000003'),0::bigint,'closure removes pending mention edges');
select pg_temp.actor(2);
select lives_ok($$select pg_temp.mutate('create',10,20,0,'Fresh root')$$,'fresh root for author reply lifecycle');
select pg_temp.actor(4);
select lives_ok($$select pg_temp.mutate('create',11,21,0,'Author reply',10)$$,'reply author creates their own reply');
select lives_ok($$select pg_temp.mutate('edit',11,22,0,'Edited author reply')$$,'reply author edits own reply');
select lives_ok($$select pg_temp.mutate('delete',11,23,1)$$,'reply author deletes own reply');
select ok(not(pg_temp.page()::text like '%Edited author reply%'),'deleted reply body is absent');
select pg_temp.actor(2);
select lives_ok($$select pg_temp.mutate('create',12,24,0,'@fixture-maker-b self mention')$$,'self mention remains plain text');
select is((select count(*) from private.comment_event_mentions m join private.comment_events e on e.id=m.event_id where e.comment_id='60000000-0000-4000-8000-000000000012'),0::bigint,'no self mention edge');
select lives_ok($$select pg_temp.mutate('create',13,25,0,'@fixture-maker-a @fixture-peer-c @unknown')$$,'three registered current usernames resolve');
select is((select count(*) from private.comment_event_mentions m join private.comment_events e on e.id=m.event_id where e.comment_id='60000000-0000-4000-8000-000000000013'),3::bigint,'three distinct registered recipients are bounded');
select ok(pg_temp.page()->'nextCursor'<>'null'::jsonb,'bounded root page supplies older cursor');
select ok(jsonb_array_length(public.list_project_comments(jsonb_build_object('projectId','30000000-0000-4000-8000-000000000001','cursor',pg_temp.page()->'nextCursor'))->'roots')>0,'older cursor retrieves a bounded next page');
update private.projects set state='deleted' where id='30000000-0000-4000-8000-000000000001';
select is((select count(*) from private.comments)+(select count(*) from private.comment_mentions)+(select count(*) from private.comment_events)+(select count(*) from private.comment_requests)+(select count(*) from private.comment_event_mentions),0::bigint,'deleted project purges full private feedback graph');
select * from finish();
rollback;
