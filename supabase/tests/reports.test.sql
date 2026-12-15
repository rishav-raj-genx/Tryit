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
create function pg_temp.report(n integer,kind text default 'project',target integer default 1,category text default 'harassment',context text default '',extra jsonb default '{}') returns jsonb language sql as $$
 select public.submit_report(jsonb_build_object('requestId','81000000-0000-4000-8000-'||lpad(n::text,12,'0'),'targetType',kind,'targetId',case when kind='comment' then '60000000' else '30000000' end||'-0000-4000-8000-'||lpad(target::text,12,'0'),'category',category,'context',context)||extra);
$$;
create function pg_temp.queue(severity text default null,status text default null,since text default null,until text default null,point jsonb default null) returns jsonb language sql as $$
 select public.admin_report_queue(jsonb_build_object('severity',severity,'status',status,'since',since,'until',until,'cursor',point));
$$;
grant execute on function pg_temp.report(integer,text,integer,text,text,jsonb),pg_temp.queue(text,text,text,text,jsonb) to anon,authenticated;
select ok(not has_table_privilege('anon','private.report_cases','SELECT'),'guest cannot read cases');
select ok(not has_table_privilege('authenticated','private.report_cases','SELECT'),'member cannot read cases directly');
select ok(not has_table_privilege('service_role','private.report_cases','SELECT'),'service cannot read cases directly');
select ok(not has_table_privilege('authenticated','private.report_receipts','SELECT'),'receipts are private');
select ok(not has_table_privilege('authenticated','private.report_cases','INSERT'),'direct report insertion denied');
select ok(not has_table_privilege('authenticated','private.report_cases','UPDATE'),'direct case status mutation denied');
select ok(not has_function_privilege('authenticated','private.record_report(jsonb,bytea,uuid,boolean,boolean)','EXECUTE'),'admission helper is private');
select ok(not has_function_privilege('anon','public.submit_report(jsonb)','EXECUTE'),'guest member-report grant denied');
select ok(not has_function_privilege('authenticated','public.submit_safety_report(jsonb,text)','EXECUTE'),'client safety backend grant denied');
select pg_temp.actor(2);
set local role authenticated;
select throws_ok('select pg_temp.queue()','42501',null,'peer cannot read private queue');
select throws_ok($$select public.admin_report_target('project','30000000-0000-4000-8000-000000000001')$$,'42501',null,'peer cannot use lookup');
select throws_ok($$select public.admin_report_case('82000000-0000-4000-8000-000000000001')$$,'42501',null,'peer cannot read case');
select is((select array_agg(key order by key) from jsonb_object_keys(pg_temp.report(1))key),array['receiptId','receivedAt'],'public receipt has only safe receipt fields');
select is(pg_temp.report(1),pg_temp.report(1),'lost-response retry has identical stored receipt');
select lives_ok('select pg_temp.report(2)','unresolved repeat with new ID accepted as receipt');
select throws_ok($$select pg_temp.report(1,context=>'Changed request')$$,'40001',null,'changed payload cannot reuse request UUID');
select throws_ok($$select pg_temp.report(3,extra=>' {"severity":"urgent"}')$$,'22023',null,'client cannot set severity');
select throws_ok($$select pg_temp.report(3,category=>'unknown')$$,'22023',null,'unknown category rejected');
select throws_ok($$select pg_temp.report(3,context=>repeat('a',501))$$,'22023',null,'oversized context rejected');
select lives_ok($$select pg_temp.report(3,category=>'privacy_leak',context=>'<script>SYNTHETIC</script> https://demo.invalid/fixture')$$,'untrusted context accepted as bounded plain text');
select lives_ok($$select pg_temp.report(4,category=>'spam')$$,'fourth receipt accepted');
select lives_ok($$select pg_temp.report(5,category=>'rights')$$,'fifth receipt accepted');
select throws_ok($$select pg_temp.report(6,category=>'impersonation')$$,'54000',null,'sixth new receipt throttled including unresolved duplicates');
select lives_ok('select pg_temp.report(1)','exact retry survives rate cap');
reset role;
select is((select count(*) from private.report_cases where category='harassment'),1::bigint,'unresolved dedup stores one case');
select is((select count(*) from private.report_receipts),5::bigint,'duplicates count toward admission limit');
select is((select severity from private.report_cases where category='privacy_leak'),'urgent','severity assigned on server');
select is((select visibility from private.projects where id='30000000-0000-4000-8000-000000000001'),'visible','report volume never hides a project');
select pg_temp.actor(1);
set local role authenticated;
select lives_ok('select pg_temp.report(20)','owner may report own project');
reset role;
select pg_temp.actor(2);
select pg_temp.mutate('create',1,1);
select pg_temp.actor(1);
set local role authenticated;
select lives_ok($$select pg_temp.report(21,'comment')$$,'maker can report peer feedback on own project');
select throws_ok($$select pg_temp.report(22,'comment',999)$$,'42501',null,'missing target unavailable');
reset role;
update private.projects set visibility='hidden' where id='30000000-0000-4000-8000-000000000002';
set local role authenticated;
select throws_ok($$select pg_temp.report(22,target=>2)$$,'42501',null,'hidden target unavailable');
reset role;
select pg_temp.actor(3);
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000003';
set local role authenticated;
select throws_ok('select pg_temp.report(30)','42501',null,'suspended member cannot report via member path');
select throws_ok('select pg_temp.queue()','42501',null,'suspended member cannot read queue');
reset role;
select pg_temp.actor(4);
delete from private.accounts where auth_user_id='00000000-0000-4000-8000-000000000004';
set local role authenticated;
select throws_ok('select pg_temp.report(40)','42501',null,'pending registration cannot report');
reset role;
select pg_temp.actor(5);
select private.operator_change_account('00000000-0000-4000-8000-000000000005','role','admin','Synthetic report admin');
set local role authenticated;
select is(jsonb_array_length(pg_temp.queue()->'items'),6,'current admin can read cases');
select is(jsonb_array_length(pg_temp.queue('urgent')->'items'),1,'severity filter');
select is(jsonb_array_length(pg_temp.queue(status=>'dismissed')->'items'),0,'status filter');
select is(jsonb_array_length(pg_temp.queue(since=>(clock_timestamp()+interval '1 day')::text)->'items'),0,'time filter');
select ok(public.admin_report_target('project','30000000-0000-4000-8000-000000000002') is not null,'admin direct lookup includes hidden target without report');
select ok(public.admin_report_target('comment','60000000-0000-4000-8000-000000000001') is not null,'admin comment lookup');
select ok(public.admin_report_target('account','00000000-0000-4000-8000-000000000002') is not null,'admin account lookup');
select ok(public.admin_report_target('project','30000000-0000-4000-8000-000000009999') is null,'unknown lookup returns null');
select ok(not(public.admin_report_target('account','00000000-0000-4000-8000-000000000002') ?| array['email','role','session','reporterId']),'lookup omits private auth/reporter data');
select lives_ok($$select public.admin_start_report_review('{"requestId":"81000000-0000-4000-8000-000000000051","targetType":"project","targetId":"30000000-0000-4000-8000-000000000002","category":"harmful_link","context":"Synthetic immediate intervention"}')$$,'admin starts direct intervention without report');
select throws_ok($$select public.admin_start_report_review('{"requestId":"81000000-0000-4000-8000-000000000052","targetType":"project","targetId":"30000000-0000-4000-8000-000000000002","category":"harmful_link","context":""}')$$,'22023',null,'direct intervention requires reason');
reset role;
select is((select status from private.report_cases where direct),'in_review','direct case enters review');
select is((select visibility from private.projects where id='30000000-0000-4000-8000-000000000002'),'hidden','direct case does not alter independent visibility');
update private.accounts set role='member' where auth_user_id='00000000-0000-4000-8000-000000000005';
set local role authenticated;
select throws_ok('select pg_temp.queue()','42501',null,'revoked admin old session denied');
select throws_ok($$select public.admin_start_report_review('{"requestId":"81000000-0000-4000-8000-000000000053","targetType":"project","targetId":"30000000-0000-4000-8000-000000000002","category":"harmful_link","context":"Synthetic direct case"}')$$,'42501',null,'revoked admin cannot start review');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select lives_ok($$select public.submit_safety_report('{"requestId":"81000000-0000-4000-8000-000000000061","targetType":"project","targetId":"30000000-0000-4000-8000-000000009999","category":"harmful_link","context":"Synthetic guest concern"}',repeat('a',64))$$,'trusted safety handler accepts nonexistent reference without enumeration');
reset role;
select is((select reporter_id from private.report_cases where target_id='30000000-0000-4000-8000-000000009999'),null::uuid,'guest safety creates no account');

select pg_temp.actor(5);
update private.accounts set role='admin' where auth_user_id='00000000-0000-4000-8000-000000000005';
insert into private.report_cases(target_type,target_id,category,context,severity,status) select 'project','30000000-0000-4000-8000-000000000001','spam','Synthetic paging case '||n,'normal','dismissed' from generate_series(1,24)n;
set local role authenticated;
select is(jsonb_array_length(pg_temp.queue(status=>'dismissed')->'items'),20,'queue page is bounded');
select ok(pg_temp.queue(status=>'dismissed')->'nextCursor'<>'null'::jsonb,'queue supplies cursor when needed');
select is(jsonb_array_length(pg_temp.queue(status=>'dismissed',point=>pg_temp.queue(status=>'dismissed')->'nextCursor')->'items'),4,'cursor gets remaining cases without overlap');
select ok(not((pg_temp.queue()->'items'->0) ?| array['reporterId','sourceKey','subjectKey','payloadHash']),'queue projection hides private source authority');
select ok(public.admin_report_case((pg_temp.queue()->'items'->0->>'id')::uuid) is not null,'admin case detail available');
select throws_ok($$select pg_temp.queue(severity=>'invalid')$$,'22023',null,'unknown severity filter denied');
select throws_ok($$select pg_temp.queue(since=>'2027-01-02T00:00:00Z',until=>'2027-01-01T00:00:00Z')$$,'22023',null,'reversed time filters denied');
select throws_ok($$select pg_temp.queue(point=>'{}')$$,'22023',null,'invalid cursor denied');
reset role;
select pg_temp.actor(3);
set local role authenticated;
select throws_ok($$select public.admin_start_report_review('{}')$$,'42501',null,'suspended admin action denied');
reset role;
select pg_temp.actor(4);
set local role authenticated;
select throws_ok('select pg_temp.queue()','42501',null,'pending queue denied');
select throws_ok($$select public.admin_start_report_review('{}')$$,'42501',null,'pending direct action denied');
reset role;
set local role anon;
select throws_ok('select pg_temp.queue()','42501',null,'guest queue denied');
select throws_ok($$select public.admin_report_case('81000000-0000-4000-8000-000000000001')$$,'42501',null,'guest case detail denied');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
update private.safety_budget set admitted=99;
set local role service_role;
select lives_ok($$select public.submit_safety_report('{"requestId":"81000000-0000-4000-8000-000000000062","targetType":"comment","targetId":"60000000-0000-4000-8000-000000009999","category":"privacy_leak","context":""}',repeat('b',64))$$,'last global safety slot admitted');
select throws_ok($$select public.submit_safety_report('{"requestId":"81000000-0000-4000-8000-000000000063","targetType":"project","targetId":"30000000-0000-4000-8000-000000009999","category":"spam","context":""}',repeat('c',64))$$,'54000',null,'global safety cap enforced');
reset role;
select pg_temp.actor(2);
select public.close_own_account('CLOSE');
select is((select count(*) from private.report_receipts where subject_key=sha256(convert_to('member:00000000-0000-4000-8000-000000000002','UTF8'))),0::bigint,'closure removes private receipt key');
select is((select count(*) from private.report_cases where reporter_id='00000000-0000-4000-8000-000000000002'),0::bigint,'closure detaches reporter');
select ok(not exists(select 1 from private.report_cases where report_key=sha256(convert_to('member:00000000-0000-4000-8000-000000000002','UTF8')) and context<>''),'closure clears reporter context');
select * from finish();
rollback;
