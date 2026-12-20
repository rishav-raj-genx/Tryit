begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
grant usage on schema extensions to anon,authenticated;
grant execute on all functions in schema extensions to anon,authenticated;
select no_plan();
create function pg_temp.uid(n integer)returns uuid language sql immutable as $$select('00000000-0000-4000-8000-000000003'||lpad(n::text,3,'0'))::uuid;$$;
create function pg_temp.gid(n integer)returns text language sql immutable as $$select '900000000003'||lpad(n::text,3,'0');$$;
create function pg_temp.pid(n integer)returns uuid language sql immutable as $$select('4a000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;$$;
insert into auth.users(id,raw_app_meta_data)select pg_temp.uid(n),'{"provider":"github","providers":["github"]}'from generate_series(1,330)n;
insert into auth.identities(id,user_id,provider,provider_id,identity_data)select gen_random_uuid(),pg_temp.uid(n),'github',pg_temp.gid(n),jsonb_build_object('sub',pg_temp.gid(n),'user_name','matrix-fixture-'||n)from generate_series(1,330)n;
insert into public.profiles(github_id,github_username,display_name)select pg_temp.gid(n),'matrix-fixture-'||n,'Maker '||n from generate_series(1,330)n;
insert into private.accounts(auth_user_id,github_id,activated_at)select pg_temp.uid(n),pg_temp.gid(n),'2026-01-01T00:00:00Z'from generate_series(1,330)n;
create function pg_temp.project(n integer,maker integer,title text,stamp timestamptz)returns void language sql as $$
 insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at)
 values(pg_temp.pid(n),pg_temp.uid(maker),pg_temp.gid(maker),decode(md5('maker'||maker),'hex'),'published',title,'Synthetic recognition demo','Synthetic recognition description',
 'https://demo.example.com/recognition'||n,'https://github.com/fixture/recognition'||n,decode(md5('recognition-repo'||n),'hex'),decode(md5('recognition-demo'||n),'hex'),stamp);
$$;
create function pg_temp.vote(project integer,voter integer,stamp timestamptz,removed timestamptz default null)returns void language plpgsql as $$
begin
 insert into private.vote_pairs(project_id,voter_id)values(pg_temp.pid(project),pg_temp.uid(voter))on conflict do nothing;
 insert into private.vote_intervals(project_id,voter_id,cast_at,removed_at)values(pg_temp.pid(project),pg_temp.uid(voter),stamp,removed);
end;$$;
create function pg_temp.feedback(project integer,author integer,stamp timestamptz)returns void language sql as $$
 insert into private.comments(id,project_id,author_id,body,created_at,updated_at)values(gen_random_uuid(),pg_temp.pid(project),pg_temp.uid(author),'Synthetic qualifying feedback',stamp,stamp);
$$;
-- Literal six-window expectations from the closeout matrix, independent of SQL ranks.
create temp table windows(kind text,ago integer,a integer,b integer,total integer,avotes integer);
insert into windows values('week',0,1,2,6,60),('week',1,11,12,6,70),('month',0,11,12,12,70),('month',1,21,22,6,80),('year',0,21,22,18,80),('year',1,31,32,6,90);
select pg_temp.project(c*10+n,n,'Matrix '||c||'/'||n,stamp+n*interval'1 second')from(values(0,'2027-07-12T00:00Z'::timestamptz),(1,'2027-07-05T00:00Z'),(2,'2027-06-01T00:00Z'),(3,'2026-01-05T00:00Z'))v(c,stamp)cross join generate_series(1,6)n;
select pg_temp.vote(c*10+n,voter,stamp+interval'1 hour')from(values(0,'2027-07-12T00:00Z'::timestamptz),(1,'2027-07-05T00:00Z'),(2,'2027-06-01T00:00Z'),(3,'2026-01-05T00:00Z'))v(c,stamp)cross join generate_series(1,6)n cross join lateral generate_series(case when n=1 then 101 else 201 end,case when n=1 then 160+c*10 else 261+c*10-n end)voter;
select pg_temp.feedback(c*10+1,author,'2027-07-14T00:00Z')from generate_series(0,3)c cross join generate_series(301,308)author;
analyze private.accounts;analyze private.projects;analyze private.vote_intervals;analyze private.comments;analyze auth.identities;analyze auth.users;analyze public.profiles;
insert into auth.sessions(id,user_id,aal)select pg_temp.uid(n),pg_temp.uid(n),'aal1'from generate_series(1,330)n;
create function pg_temp.actor(n integer)returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(n),'role','authenticated','exp',extract(epoch from now())::bigint+3600,'session_id',pg_temp.uid(n),'amr','[{"method":"oauth"}]'::jsonb,'app_metadata','{"provider":"github","providers":["github"]}'::jsonb)::text,true);$$;
select private.operator_change_account(pg_temp.uid(7),'role','admin','Synthetic ranking matrix admin');
create function pg_temp.decision(operation text,target uuid,kind text default 'project',case_key uuid default null,hold_key uuid default null)returns jsonb language plpgsql as $$
declare revision integer;case_revision integer;
begin
 if kind='account'then select moderation_revision into revision from private.accounts where auth_user_id=target;
 elsif kind='comment'then select c.revision into revision from private.comments c where id=target;
 else select p.revision into revision from private.projects p where id=target;end if;
 revision:=coalesce(revision,0);
 if case_key is not null then select c.revision into case_revision from private.report_cases c where id=case_key;end if;
 return public.admin_moderate(jsonb_build_object('action',operation,'targetType',kind,'targetId',target,'caseId',case_key,'restrictionId',hold_key,'expectedRevision',case when operation='dismiss'then null else revision end,'expectedCaseRevision',case_revision,'reasonCode','spam','reason','Synthetic explicit ranking review with independent causes','confirmation',upper(operation),'correlationId',gen_random_uuid()));
end;$$;
create function pg_temp.verify(label text,leader text,per_six integer default 6,expected_tier text default 'green',primary_maker integer default 1)returns setof text language plpgsql as $$
declare w record;p jsonb;m jsonb;r jsonb;loser jsonb;winner integer;owner integer;owner_profile jsonb;peer_profile jsonb;
begin
 owner_profile:=private.maker_recognition(pg_temp.gid(primary_maker),0,'2027-07-15T12:00Z',null);peer_profile:=private.maker_recognition(pg_temp.gid(2),0,'2027-07-15T12:00Z',null);
 for w in select *from windows loop
  p:=private.project_rankings(w.kind,w.ago,0,'2027-07-15T12:00Z');m:=private.maker_rankings(w.kind,w.ago,0,'2027-07-15T12:00Z');
  winner:=case when leader='a'then w.a else w.b end;owner:=case when leader='a'then primary_maker else 2 end;
  return next is(p#>>'{winner,projectId}',pg_temp.pid(winner)::text,label||' '||w.kind||w.ago||' winner');
  return next is((p#>>'{winner,votes}')::integer,w.avotes-case when leader='a'then 0 else 1 end,label||' exact winner votes');
  return next is((m#>>'{makers,0,supporters}')::integer,w.avotes-case when leader='a'then 0 else 1 end,label||' exact maker union');
  return next is((p->>'total')::integer,w.total/6*per_six,label||' '||w.kind||w.ago||' scored count');
  return next is(m#>>'{makers,0,makerGithubId}',pg_temp.gid(owner),label||' '||w.kind||w.ago||' maker winner');
  return next is(m#>>'{makers,0,tier}',case when owner=primary_maker then expected_tier else 'purple'end,label||' board tier uses profile helper');
  if w.ago=0 then return next is(p->'award','null'::jsonb,label||' provisional '||w.kind||' no badge');
  elsif per_six>=5 then
   return next is(p#>>'{award,projectId}',pg_temp.pid(winner)::text,label||' closed '||w.kind||' award');
   r:=case when owner=primary_maker then owner_profile else peer_profile end;loser:=case when owner=primary_maker then peer_profile else owner_profile end;
   return next ok(exists(select 1 from jsonb_array_elements(r->'awards')a where a->>'type'=w.kind and a->>'projectId'=pg_temp.pid(winner)::text and(a->>'startsAt')::timestamptz=(p#>>'{period,startsAt}')::timestamptz and(a->>'endsAt')::timestamptz=(p#>>'{period,endsAt}')::timestamptz and(a->>'votes')::integer=(p#>>'{winner,votes}')::integer and(a->>'scoredProjects')::integer=(p->>'total')::integer),label||' profile '||w.kind||' award agrees');
   return next ok(not exists(select 1 from jsonb_array_elements(loser->'awards')a where a->>'type'=w.kind and a->>'projectId'=pg_temp.pid(case when leader='a'then w.b else w.a end)::text),label||' previous profile '||w.kind||' award absent');
  else return next is(p->'award','null'::jsonb,label||' four scored '||w.kind||' no badge');end if;
 end loop;
 r:=owner_profile;
 return next is(r->>'tier',expected_tier,label||' owner current profile tier');
 return next is(r->'progress',case when r is null then null else 'null'::jsonb end,label||' no public progress');
end;$$;

create function pg_temp.deny_actions(label text)returns setof text language sql as $$
 select throws_ok(format('select public.admin_moderate(%L::jsonb)',jsonb_build_object('action',action,'targetType',case when action in('suspend','reinstate')then'account'else'project'end,'targetId','4a000000-0000-4000-8000-000000000001','caseId',null,'restrictionId',null,'expectedRevision',0,'expectedCaseRevision',null,'reasonCode','spam','reason','Synthetic denied actor','confirmation',upper(action),'correlationId',gen_random_uuid())),'42501',null,label||' denied '||action)from(values('hide'),('remove'),('restore'),('dismiss'),('suspend'),('reinstate'))a(action);
$$;
grant execute on function pg_temp.deny_actions(text)to anon,authenticated;
set local role anon;select pg_temp.deny_actions('guest');reset role;
select pg_temp.actor(1);set local role authenticated;select pg_temp.deny_actions('owner');reset role;
select pg_temp.actor(8);set local role authenticated;select pg_temp.deny_actions('peer');reset role;
update private.accounts set status='pending'where auth_user_id=pg_temp.uid(9);
select pg_temp.actor(9);set local role authenticated;select pg_temp.deny_actions('pending');reset role;
update private.accounts set status='suspended'where auth_user_id=pg_temp.uid(10);
select pg_temp.actor(10);set local role authenticated;select pg_temp.deny_actions('suspended');reset role;
select private.operator_change_account(pg_temp.uid(7),'role','member','Synthetic revoke ranking reviewer');
select pg_temp.actor(7);set local role authenticated;select pg_temp.deny_actions('revoked admin');reset role;
select private.operator_change_account(pg_temp.uid(7),'role','admin','Synthetic restore ranking reviewer');
select pg_temp.verify('initial six', 'a');
-- Reporting alone has no credit effect. The current admin then explicitly removes.
select pg_temp.actor(8);
select public.submit_report(jsonb_build_object('requestId',gen_random_uuid(),'targetType','project','targetId',pg_temp.pid(c*10+1),'category','spam','context','Synthetic ranking report-led review'))from generate_series(0,3)c;
select pg_temp.verify('report alone','a');
select pg_temp.actor(7);
create temp table holds(source text,target uuid,value jsonb);
insert into holds select 'report',target_id,pg_temp.decision('remove',target_id,'project',id)from private.report_cases where context='Synthetic ranking report-led review';
select pg_temp.verify('report removal six to five','b',5,'purple');
select pg_temp.decision('restore',target,'project',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds;
select pg_temp.verify('report restore','a');
truncate holds;
insert into holds select 'A',pg_temp.pid(c*10+1),pg_temp.decision('hide',pg_temp.pid(c*10+1))from generate_series(0,3)c;
select is((select count(*)from private.report_receipts r join holds h on r.case_id=(h.value->>'caseId')::uuid),0::bigint,'direct takedown has no report receipts');
insert into holds select 'B',pg_temp.pid(c*10+1),pg_temp.decision('remove',pg_temp.pid(c*10+1))from generate_series(0,3)c;
select pg_temp.verify('two independent direct causes','b',5,'purple');
select pg_temp.decision('restore',target,'project',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds where source='A';
select pg_temp.verify('release A cannot override B','b',5,'purple');
create temp table dismiss_cases as select target,(public.admin_start_report_review(jsonb_build_object('requestId',gen_random_uuid(),'targetType','project','targetId',target,'category','spam','context','Synthetic independent dismissal')))value from holds where source='B';
select pg_temp.decision('dismiss',d.target,'project',(select id from private.report_cases where target_id=d.target and context='Synthetic independent dismissal'))from dismiss_cases d;
select pg_temp.verify('dismiss never releases B','b',5,'purple');
select pg_temp.decision('restore',target,'project',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds where source='B';
select pg_temp.verify('release B restores','a');
truncate holds;
insert into holds select 'suspend',pg_temp.uid(1),pg_temp.decision('suspend',pg_temp.uid(1),'account');
select pg_temp.verify('maker suspended','b',5,null);
insert into holds select 'project',pg_temp.pid(c*10+1),pg_temp.decision('hide',pg_temp.pid(c*10+1))from generate_series(0,3)c;
select pg_temp.decision('restore',target,'project',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds where source='project';
select pg_temp.verify('project restore cannot override maker suspension','b',5,null);
insert into holds select 'remaining project',pg_temp.pid(c*10+1),pg_temp.decision('hide',pg_temp.pid(c*10+1))from generate_series(0,3)c;
select pg_temp.decision('reinstate',target,'account',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds where source='suspend';
select pg_temp.verify('account reinstatement cannot override project hold','b',5,'purple');
select pg_temp.decision('restore',target,'project',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds where source='remaining project';
select pg_temp.verify('maker and project reinstated','a');
-- Current voter restrictions correct every historical cutoff and are reversible.
update private.accounts set status='suspended'where auth_user_id in(select pg_temp.uid(n)from generate_series(101,110)n);
select pg_temp.verify('ten voters suspended','b',6);
update private.accounts set status='active'where auth_user_id in(select pg_temp.uid(n)from generate_series(101,110)n);
update private.vote_intervals set invalidated=true where voter_id in(select pg_temp.uid(n)from generate_series(101,110)n);
select pg_temp.verify('reviewed invalidation','b',6);
update private.vote_intervals set invalidated=false;
select pg_temp.verify('voter and fraud reversal','a');
-- Feedback suppression changes tiers only, never vote order or badge eligibility.
truncate holds;
insert into holds select 'feedback',id,pg_temp.decision('hide',id,'comment')from private.comments where project_id in(pg_temp.pid(1),pg_temp.pid(11))and author_id in(select pg_temp.uid(n)from generate_series(301,306)n);
select pg_temp.verify('hidden qualifying feedback','a',6,'purple');
select pg_temp.decision('restore',target,'comment',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds;
select pg_temp.verify('feedback restored','a');
update private.projects set state='withdrawn'where owner_id=pg_temp.uid(1);
select pg_temp.verify('author withdrawal','b',5,'purple');
update private.projects set state='published'where owner_id=pg_temp.uid(1);
select pg_temp.verify('author return','a');
truncate holds;
insert into holds select 'A',pg_temp.pid(c*10+1),pg_temp.decision('hide',pg_temp.pid(c*10+1))from generate_series(0,3)c;
insert into holds select 'F',pg_temp.pid(c*10+6),pg_temp.decision('hide',pg_temp.pid(c*10+6))from generate_series(0,3)c;
select pg_temp.verify('four scored named winner without badge','b',4,'purple');
select pg_temp.decision('restore',target,'project',(value->>'caseId')::uuid,(value->>'restrictionId')::uuid)from holds;
-- Terminal author deletion is separate from moderator visibility.
truncate holds;
insert into holds select 'terminal',pg_temp.pid(c*10+1),pg_temp.decision('hide',pg_temp.pid(c*10+1))from generate_series(0,3)c;
update private.projects set state='deleted'where owner_id=pg_temp.uid(1);
select throws_ok(format('select pg_temp.decision(''restore'',%L::uuid,''project'',%L::uuid,%L::uuid)',target,value->>'caseId',value->>'restrictionId'),'42501',null,'moderator restore of terminal author deletion denied')from holds;
select pg_temp.verify('restore cannot resurrect author deletion','b',5,'purple');
select ok(not exists(select 1 from private.projects where owner_id=pg_temp.uid(1)and first_published_at not in('2027-07-12T00:00:01Z','2027-07-05T00:00:01Z','2027-06-01T00:00:01Z','2026-01-05T00:00:01Z')),'every correction preserves original publication');
truncate holds;insert into holds select 'closure',pg_temp.uid(1),pg_temp.decision('suspend',pg_temp.uid(1),'account');
select pg_temp.actor(1);set local role authenticated;
select public.close_own_account('CLOSE');
reset role;select pg_temp.actor(7);
select throws_ok(format('select pg_temp.decision(''reinstate'',%L::uuid,''account'',%L::uuid,%L::uuid)',target,value->>'caseId',value->>'restrictionId'),'42501',null,'moderation cannot reinstate terminal closure')from holds;
select pg_temp.verify('terminal account closure','b',5,null);
-- Independent active closure has an observed positive winner before its terminal change.
select pg_temp.project(c*10+41,11,'Active closure A '||c,stamp+interval'1 second')from(values(0,'2027-07-12T00:00Z'::timestamptz),(1,'2027-07-05T00:00Z'),(2,'2027-06-01T00:00Z'),(3,'2026-01-05T00:00Z'))v(c,stamp);
select pg_temp.vote(c*10+41,voter,stamp+interval'1 hour')from(values(0,'2027-07-12T00:00Z'::timestamptz),(1,'2027-07-05T00:00Z'),(2,'2027-06-01T00:00Z'),(3,'2026-01-05T00:00Z'))v(c,stamp)cross join lateral generate_series(101,160+c*10)voter;
select pg_temp.feedback(c*10+41,author,'2027-07-14T00:00Z')from generate_series(0,3)c cross join generate_series(301,308)author;
update windows set a=a+40;
select pg_temp.verify('active closure positive control','a',6,'green',11);
select pg_temp.actor(11);set local role authenticated;select public.close_own_account('CLOSE');reset role;
select pg_temp.verify('active closure moves every award','b',5,null,11);
select *from finish();
rollback;
