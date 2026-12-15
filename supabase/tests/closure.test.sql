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
create function pg_temp.decision(operation text,kind text default 'project',target integer default 1,revision integer default 0,case_key uuid default null,case_revision integer default null,hold_key uuid default null,request integer default 1,extra jsonb default '{}') returns jsonb language sql as $$
 select public.admin_moderate(jsonb_build_object('action',operation,'targetType',kind,'targetId',case kind when 'account' then '00000000' when 'comment' then '60000000' else '30000000' end||'-0000-4000-8000-'||lpad(target::text,12,'0'),
 'caseId',case_key,'restrictionId',hold_key,'expectedRevision',case when operation='dismiss' then null else revision end,'expectedCaseRevision',case_revision,'reasonCode','harassment','reason','Synthetic moderation reason','confirmation',upper(operation),'correlationId','91000000-0000-4000-8000-'||lpad(request::text,12,'0'))||extra);
$$;
grant execute on function pg_temp.decision(text,text,integer,integer,uuid,integer,uuid,integer,jsonb) to authenticated,anon;
create temp table decisions(key text primary key,value jsonb);
grant select,insert on decisions to authenticated;
grant select on decisions to anon,service_role;
select pg_temp.actor(2);select pg_temp.mutate('create',1,1);select pg_temp.actor(1);select pg_temp.mutate('create',2,2,0,'Synthetic maker reply',1);
select pg_temp.actor(5);select private.operator_change_account('00000000-0000-4000-8000-000000000005','role','admin','Synthetic moderation admin');
select ok(not has_table_privilege('authenticated','private.action_notices','SELECT'),'recipient has no direct notice table access');
select ok(not has_table_privilege('service_role','private.action_reviews','UPDATE'),'service API cannot answer reviews');
select ok(not has_function_privilege('authenticated','private.operator_hold_case(uuid,text,timestamptz,timestamptz)','EXECUTE'),'client cannot set retention hold');
select ok(not has_function_privilege('service_role','private.operator_prune_safety_records()','EXECUTE'),'service cannot prune audit');
select pg_temp.actor(5);insert into decisions values('hide',pg_temp.decision('hide',request=>101));
select is((select count(*)::integer from private.action_notices),1,'decision and recipient notice commit together');
set local role authenticated;
select pg_temp.actor(1);
select is(jsonb_array_length(public.list_action_notices('{"cursor":null}')->'items'),1,'owner sees action despite public removal');
select ok(not ((public.list_action_notices('{"cursor":null}')->'items'->0) ?| array['actorId','caseId','reason','reporterId','context']),'recipient notice omits reporter/internal audit reason');
select pg_temp.actor(2);
select is(jsonb_array_length(public.list_action_notices('{"cursor":null}')->'items'),0,'peer cannot see owner action notices');
reset role;
select pg_temp.actor(5);insert into decisions values('suspend',pg_temp.decision('suspend','account',1,0,request=>102));
select pg_temp.actor(1);set local role authenticated;
select is(jsonb_array_length(public.list_action_notices('{"cursor":null}')->'items'),2,'suspended recipient reads project and account notices');
select throws_ok($$select private.require_active_member()$$,'42501',null,'recipient review access does not restore participation');
create function pg_temp.review_input(r integer default 1,note text default 'Synthetic review',notice uuid default null) returns jsonb language sql as $$select jsonb_build_object('requestId','95000000-0000-4000-8000-'||lpad(r::text,12,'0'),'noticeId',coalesce(notice,(public.list_action_notices('{"cursor":null}')->'items'->0->>'id')::uuid),'note',note);$$;
grant execute on function pg_temp.review_input(integer,text,uuid) to anon,authenticated;
select is(public.request_action_review(pg_temp.review_input())->>'receiptId','95000000-0000-4000-8000-000000000001','restricted recipient records review receipt');
select is(public.request_action_review(pg_temp.review_input())->>'receiptId','95000000-0000-4000-8000-000000000001','exact retry returns same receipt');
select throws_ok($$select public.request_action_review(pg_temp.review_input(1,'Different'))$$,'40001',null,'changed retry conflicts');
select throws_ok($$select public.request_action_review(pg_temp.review_input(2))$$,'40001',null,'one review per decision');
select throws_ok($$select public.request_action_review(pg_temp.review_input()||'{"role":"admin"}')$$,'22023',null,'review cannot submit role');
select throws_ok($$select public.request_action_review(pg_temp.review_input(2,''))$$,'22023',null,'empty review denied');
select pg_temp.actor(2);
select throws_ok($$select public.request_action_review(pg_temp.review_input(3,'Synthetic',(select (value->>'restrictionId')::uuid from decisions where key='hide')))$$,'42501',null,'guessed unrelated UUID grants no review access');
select throws_ok('select public.admin_action_reviews()','42501',null,'peer cannot read private review queue');
select pg_temp.actor(5);
select is(jsonb_array_length(public.admin_action_reviews()),1,'current admin sees actual pending review');
create function pg_temp.reply(confirmation text default 'REVIEW',revision integer default 0,reply text default 'Synthetic review considered; use separate restoration') returns jsonb language sql as $$select public.respond_action_review(jsonb_build_object('reviewId','95000000-0000-4000-8000-000000000001','responseId','96000000-0000-4000-8000-000000000001','expectedRevision',revision,'response',reply,'confirmation',confirmation));$$;
grant execute on function pg_temp.reply(text,integer,text) to anon,authenticated;
select throws_ok($$select pg_temp.reply('')$$,'22023',null,'review response confirmation required');
select throws_ok($$select pg_temp.reply(revision=>1)$$,'40001',null,'response uses current review revision');
select lives_ok('select pg_temp.reply()','current admin records recipient-safe response');
select lives_ok('select pg_temp.reply()','exact response retry idempotent');
select throws_ok($$select pg_temp.reply(reply=>'Changed')$$,'40001',null,'changed response replay denied');
select is(jsonb_array_length(public.admin_action_reviews()),0,'responded review leaves open queue');
select pg_temp.actor(1);
select is(public.list_action_notices('{"cursor":null}')->'items'->0->'review'->>'state','responded','restricted recipient sees actual response');
select ok(not ((public.list_action_notices('{"cursor":null}')->'items'->0->'review') ? 'reviewerId'),'reviewer identifier stays private');
reset role;
select is((select visibility from private.projects where id='30000000-0000-4000-8000-000000000001'),'hidden','answering review never restores listing');
select is((select status from private.accounts where auth_user_id='00000000-0000-4000-8000-000000000001'),'suspended','answering review never reinstates account');
select pg_temp.actor(5);
select private.operator_change_account('00000000-0000-4000-8000-000000000005','role','member','Synthetic revoked reviewer');
set local role authenticated;
select throws_ok('select public.admin_action_reviews()','42501',null,'old reviewer session denied after role revocation');
select throws_ok('select pg_temp.reply()','42501',null,'revoked admin cannot replay successful response');
reset role;
-- A failed delivery must roll back enforcement AND ledger, not leave an unnotified decision.
select private.operator_change_account('00000000-0000-4000-8000-000000000005','role','admin','Synthetic reviewer recovery');
create function pg_temp.fail_notice() returns trigger language plpgsql as $$begin raise exception using errcode='P0001',message='Synthetic notice failure';end;$$;
create trigger zzz_fixture_notice before insert on private.action_notices for each row execute function pg_temp.fail_notice();
select throws_ok($$select pg_temp.decision('hide','project',2,0,request=>103)$$,'P0001',null,'failed notice aborts moderation transaction');
drop trigger zzz_fixture_notice on private.action_notices;
select is((select visibility from private.projects where id='30000000-0000-4000-8000-000000000002'),'visible','notice failure leaves public state unchanged');
select is((select count(*)::integer from private.moderation_events),2,'notice failure leaves no orphan event');
select pg_temp.actor(1);set local role authenticated;
select throws_ok($$select public.close_own_account('')$$,'22023',null,'closure requires exact CLOSE');
select lives_ok($$select public.close_own_account('CLOSE')$$,'restricted recipient can close account');
select throws_ok($$select public.list_action_notices('{"cursor":null}')$$,'42501',null,'old closed session loses private access immediately');
reset role;
select is((select count(*)::integer from private.action_notices),0,'closure removes recipient action notices');
select is((select count(*)::integer from private.action_reviews),0,'closure erases recipient review notes/responses');
select is((select count(*)::integer from auth.sessions where user_id='00000000-0000-4000-8000-000000000001'),0,'closure revokes all sessions');
select is((select count(*)::integer from public.profiles where github_id='900000000000001'),0,'closed profile absent');
select ok(not exists(select 1 from private.projects where owner_id='00000000-0000-4000-8000-000000000001' or maker_github_id='900000000000001'),'raw project identity detached');
select is((select count(*)::integer from private.moderation_events),2,'closure preserves minimal restricted enforcement ledger');
select is((select count(*)::integer from private.moderation_restrictions where active),2,'closure never releases restrictions');
-- Retention is a guarded operator operation; no arbitrary time override or application event mutation.
select pg_temp.actor(5);select pg_temp.decision('suspend','account',2,0,request=>104);
select throws_ok($$select private.operator_hold_case((select case_id from private.moderation_events where target_id='00000000-0000-4000-8000-000000000002'),' ',clock_timestamp()+interval '1 day',clock_timestamp()+interval '1 hour')$$,'22023',null,'hold requires recorded basis');
select throws_ok($$select private.operator_hold_case((select case_id from private.moderation_events where target_id='00000000-0000-4000-8000-000000000002'),'Synthetic',clock_timestamp()+interval '366 days',clock_timestamp()+interval '1 day')$$,'22023',null,'hold cannot be indefinite');
select lives_ok($$select private.operator_hold_case((select case_id from private.moderation_events where target_id='00000000-0000-4000-8000-000000000002'),'Synthetic scoped preservation',clock_timestamp()+interval '1 day',clock_timestamp()+interval '1 hour')$$,'scoped finite hold accepted');
update private.action_notices set created_at=clock_timestamp()-interval '181 days';
update private.moderation_events set created_at=clock_timestamp()-interval '181 days';
update private.report_cases set created_at=clock_timestamp()-interval '181 days',context='Synthetic old context';
select lives_ok('select private.operator_prune_safety_records()','guarded retention pruning runs');
select is((select count(*)::integer from private.moderation_events),3,'active enforcement events survive ordinary pruning');
select is((select context from private.report_cases where target_id='00000000-0000-4000-8000-000000000002'),'Synthetic old context','valid hold preserves scoped context');
select is((select count(*)::integer from private.report_cases where target_id<>'00000000-0000-4000-8000-000000000002' and context<>''),0,'unheld expired contexts erased');
select is((select count(*)::integer from private.action_notices),1,'scoped held recipient notice retained privately');
update private.retention_holds set expires_at=clock_timestamp()-interval '1 second',review_at=clock_timestamp()-interval '2 seconds',created_at=clock_timestamp()-interval '2 days';
select lives_ok('select private.operator_prune_safety_records()','expired hold no longer prevents cleanup');
select is((select count(*)::integer from private.action_notices),0,'expired notice removed after hold expiry');
select is((select count(*)::integer from private.report_cases where context<>''),0,'hold expiry erases old context');
select lives_ok('select private.operator_prune_safety_records()','cleanup is idempotent and retriable');
update private.moderation_restrictions set ended_at=clock_timestamp()-interval '181 days' where target_id='00000000-0000-4000-8000-000000000001' or target_id='30000000-0000-4000-8000-000000000001';
select lives_ok('select private.operator_prune_safety_records()','terminal closure ends enforcement retention purpose after180 days');
select is((select count(*)::integer from private.moderation_events),1,'expired terminal ledger removed without lifting a live account restriction');
select is((select count(*)::integer from private.moderation_restrictions),1,'terminal restriction pointer pruned after its purpose ends');
select pg_temp.actor(5);insert into decisions values('pending-suspend',pg_temp.decision('suspend','account',4,0,request=>105));
select pg_temp.decision('reinstate','account',4,1,(value->>'caseId')::uuid,(value->>'caseRevision')::integer,(value->>'restrictionId')::uuid,106) from decisions where key='pending-suspend';
update private.accounts set status='pending' where auth_user_id='00000000-0000-4000-8000-000000000004';
select pg_temp.actor(4);set local role authenticated;
select is(jsonb_array_length(public.list_action_notices('{"cursor":null}')->'items'),2,'pending recipient can read own action notices');
select lives_ok($$select public.request_action_review(pg_temp.review_input(10,'Synthetic pending review'))$$,'pending recipient has review channel');
select throws_ok('select public.admin_action_reviews()','42501',null,'pending recipient never gains admin review queue');
set local role anon;
select throws_ok($$select public.list_action_notices('{"cursor":null}')$$,'42501',null,'guest cannot read private action notices');
select throws_ok($$select public.request_action_review(pg_temp.review_input(11))$$,'42501',null,'guest cannot submit private review');
reset role;select pg_temp.actor(5);
do $$declare n integer;rev integer;begin for n in 1..6 loop select moderation_revision into rev from private.accounts where auth_user_id='00000000-0000-4000-8000-000000000003';perform pg_temp.decision('suspend','account',3,rev,request=>110+n);end loop;end$$;
select pg_temp.actor(3);set local role authenticated;
select lives_ok($$do $rate$declare n integer:=20;notice jsonb;begin for notice in select value from jsonb_array_elements(public.list_action_notices('{"cursor":null}')->'items') limit 5 loop n:=n+1;perform public.request_action_review(pg_temp.review_input(n,'Synthetic limited review',(notice->>'id')::uuid));end loop;end$rate$;$$,'five new restricted review requests admitted per hour');
select throws_ok($$select public.request_action_review(pg_temp.review_input(30,'Synthetic over limit',((public.list_action_notices('{"cursor":null}')->'items')->5->>'id')::uuid))$$,'54000',null,'sixth restricted review throttled');
select throws_ok('select public.admin_action_reviews()','42501',null,'suspended recipient cannot read admin review queue');
select throws_ok('select pg_temp.reply()','42501',null,'suspended recipient cannot answer review');
reset role;
insert into private.safety_budget(hour,admitted) values(date_trunc('hour',clock_timestamp())-interval '25 hours',1),(date_trunc('hour',clock_timestamp()),1) on conflict(hour) do update set admitted=1;
select lives_ok('select private.operator_prune_safety_records()','daily maintenance prunes admission records even without a later report');
select is((select count(*)::integer from private.safety_budget where hour<date_trunc('hour',clock_timestamp())-interval '24 hours'),0,'expired source budget removed');
select is((select count(*)::integer from private.safety_budget where hour=date_trunc('hour',clock_timestamp())),1,'current source budget preserved');
select * from finish();rollback;
