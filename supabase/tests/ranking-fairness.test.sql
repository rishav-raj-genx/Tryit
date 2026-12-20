begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
grant usage on schema extensions to anon,authenticated;
grant execute on all functions in schema extensions to anon,authenticated;
select no_plan();
create function pg_temp.uid(n integer)returns uuid language sql immutable as $$select('00000000-0000-4000-8000-000000005'||lpad(n::text,3,'0'))::uuid;$$;
create function pg_temp.gid(n integer)returns text language sql immutable as $$select '900000000005'||lpad(n::text,3,'0');$$;
create function pg_temp.pid(n integer)returns uuid language sql immutable as $$select('4e000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;$$;
insert into auth.users(id,raw_app_meta_data)select pg_temp.uid(n),'{"provider":"github","providers":["github"]}'from generate_series(1,124)n;
insert into auth.identities(id,user_id,provider,provider_id,identity_data)select gen_random_uuid(),pg_temp.uid(n),'github',pg_temp.gid(n),jsonb_build_object('sub',pg_temp.gid(n),'user_name','fairness-fixture-'||n)from generate_series(1,124)n;
insert into public.profiles(github_id,github_username,display_name)select pg_temp.gid(n),'fairness-fixture-'||n,'Maker '||n from generate_series(1,124)n;
insert into private.accounts(auth_user_id,github_id,activated_at)select pg_temp.uid(n),pg_temp.gid(n),'2026-01-01T00:00:00Z'from generate_series(1,124)n;
create function pg_temp.project(n integer,maker integer,title text,stamp timestamptz)returns void language sql as $$
 insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at)
 values(pg_temp.pid(n),pg_temp.uid(maker),pg_temp.gid(maker),decode(md5('maker'||maker),'hex'),'published',title,'Synthetic recognition demo','Synthetic recognition description',
 'https://demo.example.com/recognition'||case when n=10 then 1 else n end,'https://github.com/fixture/recognition'||case when n=10 then 1 else n end,decode(md5('recognition-repo'||case when n=10 then 1 else n end),'hex'),decode(md5('recognition-demo'||case when n=10 then 1 else n end),'hex'),stamp);
$$;
create function pg_temp.vote(project integer,voter integer,stamp timestamptz,removed timestamptz default null)returns void language plpgsql as $$
begin
 insert into private.vote_pairs(project_id,voter_id)values(pg_temp.pid(project),pg_temp.uid(voter))on conflict do nothing;
 insert into private.vote_intervals(project_id,voter_id,cast_at,removed_at)values(pg_temp.pid(project),pg_temp.uid(voter),stamp,removed);
end;$$;
create function pg_temp.feedback(project integer,author integer,stamp timestamptz)returns void language sql as $$
 insert into private.comments(id,project_id,author_id,body,created_at,updated_at)values(gen_random_uuid(),pg_temp.pid(project),pg_temp.uid(author),'Synthetic qualifying feedback',stamp,stamp);
$$;

-- Frozen pre-optimization predicates: equivalence checks do not call batch helpers.
create function pg_temp.reference_account_eligible(actor uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.accounts a join public.profiles p on p.github_id=a.github_id join auth.users u on u.id=a.auth_user_id
 join auth.identities i on i.user_id=a.auth_user_id where a.auth_user_id=actor and a.status='active'
 and private.moderation_level('account',a.auth_user_id)='visible' and not exists(select 1 from private.account_closures where github_hash=private.identity_hash(a.github_id))
 and i.provider='github' and i.provider_id=a.github_id and i.identity_data->>'sub'=a.github_id and i.identity_data->>'user_name'=p.github_username
 and u.deleted_at is null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
 and (select count(*) from auth.identities all_ids where all_ids.user_id=a.auth_user_id)=1
 and not exists(select 1 from auth.identities other where other.provider='github' and other.provider_id<>a.github_id and lower(other.identity_data->>'user_name')=lower(p.github_username)));
$$;
create function pg_temp.reference_project_eligible(project uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.projects p join private.accounts a on a.auth_user_id=p.owner_id where p.id=project and p.state='published'
 and p.visibility='visible' and private.content_visibility('project',p.id,p.moderation_base_visibility)='visible' and p.maker_github_id=a.github_id and pg_temp.reference_account_eligible(a.auth_user_id));
$$;
create function pg_temp.reference_comment_eligible(comment uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.comments c where c.id=comment and c.state='visible' and c.visibility='visible'
 and private.content_visibility('comment',c.id,c.moderation_base_visibility)='visible' and pg_temp.reference_account_eligible(c.author_id) and pg_temp.reference_project_eligible(c.project_id)
 and (c.parent_id is null or exists(select 1 from private.comments root where root.id=c.parent_id and root.project_id=c.project_id and root.parent_id is null
 and root.state='visible' and root.visibility='visible' and private.content_visibility('comment',root.id,root.moderation_base_visibility)='visible' and pg_temp.reference_account_eligible(root.author_id))));
$$;
create function pg_temp.board(kind text default 'week',ago integer default 1,stamp timestamptz default '2027-01-03T18:30:00Z')returns jsonb language sql as $$select private.project_rankings(kind,ago,0,stamp);$$;
create function pg_temp.scores(kind text default 'week',ago integer default 1,stamp timestamptz default '2027-01-03T18:30:00Z')returns text language sql as $$select string_agg(p->>'title'||':'||(p->>'votes'),','order by(p->>'rank')::integer)from jsonb_array_elements(pg_temp.board(kind,ago,stamp)->'projects')p;$$;
create function pg_temp.makers(kind text default 'week',ago integer default 1,stamp timestamptz default '2027-01-03T18:30:00Z')returns jsonb language sql as $$select private.maker_rankings(kind,ago,0,stamp);$$;
create function pg_temp.equivalent(label text)returns setof text language sql as $$
 select is(array(select auth_user_id from private.eligible_accounts(null)order by 1),array(select auth_user_id from private.accounts where pg_temp.reference_account_eligible(auth_user_id)order by 1),label||': batch accounts equal original predicate')
 union all select is(array(select id from private.eligible_projects(null)order by 1),array(select id from private.projects where pg_temp.reference_project_eligible(id)order by 1),label||': batch projects equal original predicate')
 union all select is(array(select id from private.eligible_comments(null)order by 1),array(select id from private.comments where pg_temp.reference_comment_eligible(id)order by 1),label||': batch comments equal original predicate');
$$;
select pg_temp.project(n,1,'C'||n,'2026-12-28T00:00:00Z'::timestamptz+(n-1)*interval'1 second')from generate_series(1,6)n;
select pg_temp.vote(p,n,'2026-12-28T01:00:00Z')from generate_series(1,6)p cross join generate_series(101,110)n;
select pg_temp.project(7,2,'Star','2026-12-31T18:29:00Z');
select pg_temp.project(8,3,'B','2026-12-31T18:30:00Z');
select pg_temp.project(9,4,'L','2027-01-03T18:29:59.999999Z');
select pg_temp.project(10,2,'D','2027-01-02T00:00:00Z');
insert into private.repository_cache(repository_id,snapshot,checked_at)values('1000700','{"repositoryId":"1000700","canonicalUrl":"https://github.com/fixture/recognition7","fullName":"fixture/recognition7","description":"Synthetic popular repository","language":"TypeScript","stars":1000000,"pushedAt":"2026-12-01T00:00:00Z","fork":false,"archived":false}',clock_timestamp());
update private.projects set repository_id='1000700'where id=pg_temp.pid(7);
select pg_temp.vote(8,n,'2027-01-03T18:29:59Z'::timestamptz+(n-111)*interval'1 microsecond',case when n=122 then '2027-01-03T18:30:00Z'::timestamptz else null end)from generate_series(111,122)n;
select pg_temp.vote(9,123,'2027-01-03T18:30:00.000001Z');select pg_temp.vote(9,124,'2027-01-03T18:30:00.000002Z');
select is(pg_temp.scores('week',0,'2027-01-03T18:29:59.999998Z'),'B:12,C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','hand oracle: burst and stable publication tie-breaks before cutoff');
select is(pg_temp.board('week',0,'2027-01-03T18:29:59.999998Z')->'award','null'::jsonb,'live burst has no badge');
select is(pg_temp.scores(),'B:12,C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','closed cutoff includes vote removed exactly at end');
select is(pg_temp.board()#>>'{award,votes}','12','closed winner receives twelve-vote Week award');
select is(pg_temp.board()#>>'{award,scoredProjects}','7','seven positive projects qualify');
select is(pg_temp.board('week',0)->'projects','[]'::jsonb,'new week empty without moving late publication');
select is(pg_temp.board('week',0)->'winner','null'::jsonb,'empty week has no winner');
select is(pg_temp.scores('month',0,'2027-01-03T18:30:00.000003Z'),'B:11,L:2','live January excludes exact-cutoff removal but includes late votes');
select is(pg_temp.scores('year',0,'2027-01-03T18:30:00.000003Z'),'B:11,L:2','live year uses original January cohorts');
select is(pg_temp.scores('month',1),'C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','December excludes January midnight original publications');
select is(pg_temp.scores('year',1),'C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','2026 excludes January midnight original publications');
select is(pg_temp.board('month',1)->'award','null'::jsonb,'ten below month badge threshold');
select is(pg_temp.board('year',1)->'award','null'::jsonb,'ten below year badge threshold');
select is(pg_temp.makers()#>>'{makers,0,supporters}','12','burst maker union twelve');
select is(pg_temp.makers()#>>'{makers,1,supporters}','10','small group union ten, not sixty');
select is(pg_temp.makers()#>>'{makers,1,projects,4,projectId}',pg_temp.pid(5)::text,'top-five ends at C5 by independent publication order');
select is(jsonb_array_length(pg_temp.makers()->'makers'),2,'external stars and disputed duplicate add no ranked makers');
select is(private.lifetime_recognition(pg_temp.uid(2),'2027-01-04Z')->>'tier','purple','one million stars and no supporters give no lifetime advantage');
select is((select snapshot->>'stars'from private.repository_cache where repository_id='1000700'),'1000000','external star fixture stored independently of rank facts');
select throws_ok($$insert into private.projects select (jsonb_populate_record(p,jsonb_build_object('id',pg_temp.pid(11)))).*from private.projects p where p.id=pg_temp.pid(1)$$,'23505',null,'same-maker canonical duplicate rejected atomically');
select is((select count(*)from private.projects),10::bigint,'duplicate failure adds no listing');

select is((select string_agg(m->>'supporters',','order by(m->>'rank')::integer)from jsonb_array_elements(pg_temp.makers('month',0,'2027-01-03T18:30:00.000003Z')->'makers')m),'11,2','January maker unions match hand eleven and two');
select is(pg_temp.makers('month',1)#>>'{makers,0,supporters}','10','December maker union ten, independent of six listings');
select is((select count(*)from generate_series(1,4)n where private.lifetime_recognition(pg_temp.uid(n),'2027-01-04Z')->>'tier'='purple'),4::bigint,'all four makers lack qualifying feedback and remain Purple');

-- Authenticated retries with a common synthetic request network do not create points.
insert into auth.sessions(id,user_id,aal)select pg_temp.uid(n),pg_temp.uid(n),'aal1'from generate_series(1,124)n;
create function pg_temp.actor(n integer)returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(n),'role','authenticated','exp',extract(epoch from now())::bigint+3600,'session_id',pg_temp.uid(n),'amr','[{"method":"oauth"}]'::jsonb,'app_metadata','{"provider":"github","providers":["github"]}'::jsonb)::text,true);$$;
select pg_temp.actor(101);select set_config('request.headers','{"x-forwarded-for":"203.0.113.42"}',true);
set local role authenticated;
select public.set_project_vote('{"projectId":"4e000000-0000-4000-8000-000000000001","requestId":"4e000000-0000-4000-8000-000000000101","on":true,"expectedRevision":0}');
select public.set_project_vote('{"projectId":"4e000000-0000-4000-8000-000000000001","requestId":"4e000000-0000-4000-8000-000000000101","on":true,"expectedRevision":0}');
reset role;
select is((select count(*)from private.vote_intervals where project_id=pg_temp.pid(1)),10::bigint,'repeated ON receipt cannot amplify small group');
select is((select count(*)from private.accounts where auth_user_id between pg_temp.uid(101)and pg_temp.uid(110)and status='active'),10::bigint,'shared-network context never suspends supporters');

-- Late withdrawal and recast preserve closed history, while fraud corrections are reversible.
update private.vote_intervals set removed_at='2027-01-04T00:00:00Z'where project_id=pg_temp.pid(8)and voter_id=pg_temp.uid(121);
select is(pg_temp.scores('month',0,'2027-01-04T00:00:00.000001Z'),'B:10,L:2','late undo changes live month');
select is(pg_temp.scores('week',1,'2027-01-04T00:00:00.000001Z'),'B:12,C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','late undo preserves closed burst twelve');
update private.vote_intervals set removed_at='2027-01-04T00:00:01Z'where project_id=pg_temp.pid(1)and voter_id=pg_temp.uid(101);
select pg_temp.vote(1,101,'2027-01-04T00:00:02Z');
select is((select count(*)from private.ranking_supporters('-infinity','infinity','2027-01-04T00:00:03Z')where project_id=pg_temp.pid(1)),10::bigint,'recast distinct voter returns ten, never eleven');
select is(pg_temp.scores('week',1,'2027-01-04T00:00:03Z'),'B:12,C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','recast leaves closed interval ten');
select is(pg_temp.board('week',0,'2027-01-04T00:00:03Z')->'projects','[]'::jsonb,'recast cannot migrate publication into next week');
-- Existing report queue and explicit admin decision, with unmodified server audit time.
select pg_temp.actor(102);
set local role authenticated;
select public.submit_report('{"requestId":"4e000000-0000-4000-8000-000000000201","targetType":"project","targetId":"4e000000-0000-4000-8000-000000000008","category":"spam","context":"Synthetic disputed burst; review original evidence, no network penalty"}');
reset role;
select is(pg_temp.scores(),'B:12,C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','report alone does not suppress burst');
select private.operator_change_account(pg_temp.uid(5),'role','admin','Synthetic fairness reviewer');select pg_temp.actor(5);
create temp table review as select case_id from private.report_receipts where request_id='4e000000-0000-4000-8000-000000000201';
grant select on review to authenticated;
create function pg_temp.decision(operation text,revision integer,request integer,hold uuid default null)returns jsonb language sql as $$
 select public.admin_moderate(jsonb_build_object('action',operation,'targetType','project','targetId',pg_temp.pid(8),'caseId',(select case_id from review),'restrictionId',hold,'expectedRevision',case when operation='dismiss'then null else revision end,'expectedCaseRevision',revision,'reasonCode','spam','reason','Synthetic manual review of underlying evidence, no IP inference','confirmation',upper(operation),'correlationId',pg_temp.pid(request)));
$$;
grant execute on function pg_temp.decision(text,integer,integer,uuid),pg_temp.pid(integer)to authenticated;
create temp table decisions(value jsonb);grant select,insert on decisions to authenticated;
set local role authenticated;
select ok(public.admin_report_case((select case_id from review))is not null,'current admin inspects existing private case');
insert into decisions select pg_temp.decision('hide',0,301);
reset role;
select is(pg_temp.scores(),'C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','explicit reviewed quarantine moves award to C1');
select pg_temp.equivalent('reviewed project hold');
set local role authenticated;
select pg_temp.decision('restore',1,302,(select(value->>'restrictionId')::uuid from decisions));
reset role;
select is(pg_temp.board()#>>'{award,projectId}',pg_temp.pid(8)::text,'manual release restores closed burst winner');
select ok(not exists(select 1 from private.moderation_events where created_at<transaction_timestamp()-interval'1 minute'or created_at>clock_timestamp()+interval'1 second'),'review audit retains real server timestamps');
update private.vote_intervals set invalidated=true where project_id=pg_temp.pid(8)and voter_id in(pg_temp.uid(118),pg_temp.uid(119),pg_temp.uid(120));
select is(pg_temp.scores(),'C1:10,C2:10,C3:10,C4:10,C5:10,C6:10,B:9','documented operator correction changes closed history from twelve to nine');
select is(pg_temp.board()#>>'{award,projectId}',pg_temp.pid(1)::text,'fraud correction moves award to C1');
select is(pg_temp.makers()#>>'{makers,0,supporters}','10','corrected maker union ten beats nine');
update private.vote_intervals set invalidated=false where project_id=pg_temp.pid(8);
select is(pg_temp.board()#>>'{award,projectId}',pg_temp.pid(8)::text,'reversed correction restores B');
update private.projects set state='withdrawn'where id=pg_temp.pid(8);
select is(pg_temp.board()#>>'{award,projectId}',pg_temp.pid(1)::text,'withdrawal moves award to C1');
select is(pg_temp.board()#>>'{award,scoredProjects}','6','withdrawn project not scored');
update private.projects set state='published'where id=pg_temp.pid(8);
update private.accounts set status='suspended'where auth_user_id=pg_temp.uid(3);
select pg_temp.equivalent('suspended maker');
select is(pg_temp.board()#>>'{award,projectId}',pg_temp.pid(1)::text,'maker suspension moves award to C1');
update private.accounts set status='active'where auth_user_id=pg_temp.uid(3);
select is(pg_temp.board()#>>'{award,projectId}',pg_temp.pid(8)::text,'reinstatement restores original winner');
select is((select first_published_at from private.projects where id=pg_temp.pid(8)),'2026-12-31T18:30:00Z'::timestamptz,'all corrections preserve first publication');

-- Ownership dispute uses the existing case queue, with an explicit human dismissal.
select pg_temp.actor(102);
set local role authenticated;
select public.submit_report('{"requestId":"4e000000-0000-4000-8000-000000000202","targetType":"project","targetId":"4e000000-0000-4000-8000-000000000010","category":"spam","context":"Synthetic duplicate ownership dispute for manual evidence review"}');
reset role;
create temp table copy_review as select case_id from private.report_receipts where request_id='4e000000-0000-4000-8000-000000000202';
grant select on copy_review to authenticated;
select pg_temp.actor(5);
set local role authenticated;
select ok(public.admin_report_case((select case_id from copy_review))is not null,'admin reviews duplicate ownership dispute');
select public.admin_moderate(jsonb_build_object('action','dismiss','targetType','project','targetId',pg_temp.pid(10),'caseId',(select case_id from copy_review),'restrictionId',null,'expectedRevision',null,'expectedCaseRevision',0,'reasonCode','spam','reason','Synthetic manual review: insufficient evidence, no automatic penalty','confirmation','DISMISS','correlationId',pg_temp.pid(303)));
reset role;
select is((select status from private.accounts where auth_user_id=pg_temp.uid(2)),'active','duplicate allegation never automatically bans maker');
select is(pg_temp.scores(),'B:12,C1:10,C2:10,C3:10,C4:10,C5:10,C6:10','dispute and dismissal do not assign points or change ranking');

-- Compare batched and original predicates for malformed identities and threaded feedback.
select pg_temp.feedback(1,101,'2026-12-28T02:00Z');
insert into private.comments(id,project_id,author_id,parent_id,body)select pg_temp.pid(401),pg_temp.pid(1),pg_temp.uid(102),id,'Synthetic reply'from private.comments limit 1;
select pg_temp.equivalent('clean root and reply');
update private.comments set visibility='hidden'where parent_id is null;
select pg_temp.equivalent('hidden root suppresses reply');
update private.comments set visibility='visible';
update auth.users set is_anonymous=true where id=pg_temp.uid(101);
update auth.users set banned_until=now()+interval'1 day'where id=pg_temp.uid(102);
update auth.users set deleted_at=now()where id=pg_temp.uid(103);
update auth.identities set identity_data=identity_data||'{"sub":"forged"}'where user_id=pg_temp.uid(104);
update auth.identities set identity_data=identity_data||'{"user_name":"renamed"}'where user_id=pg_temp.uid(105);
-- Simulate pre-existing malformed provider rows; restore the write guard immediately.
alter table auth.identities disable trigger tryit_github_identity;
insert into auth.identities(id,user_id,provider,provider_id,identity_data)values(gen_random_uuid(),pg_temp.uid(106),'email','synthetic-extra','{}');
insert into auth.identities(id,user_id,provider,provider_id,identity_data)values(gen_random_uuid(),pg_temp.uid(107),'github','999999999995','{"sub":"999999999995","user_name":"FAIRNESS-FIXTURE-108"}');
alter table auth.identities enable trigger tryit_github_identity;
update private.accounts set status='pending'where auth_user_id=pg_temp.uid(109);
select pg_temp.equivalent('anonymous banned deleted forged renamed linked and colliding identities');
select ok(not private.account_eligible(pg_temp.uid(108)),'case-insensitive raw GitHub collision remains ineligible');
select ok(not private.comment_eligible(pg_temp.pid(401)),'ineligible root author suppresses reply');
select is((select count(*)from private.eligible_accounts('{}'::uuid[])),0::bigint,'empty target never expands to all accounts');
select ok(not has_function_privilege(role,signature,'EXECUTE'),role||' cannot access raw batch '||signature)
from(values('anon'),('authenticated'),('service_role'))r(role)cross join(values('private.eligible_accounts(uuid[])'),('private.eligible_projects(uuid[])'),('private.eligible_comments(uuid[])'))f(signature);

-- Pure reads at exact rollover instants require no scheduler and mutate no facts.
create temp table fingerprint as select md5(string_agg(to_jsonb(p)::text,''order by id))projects,(select md5(string_agg(to_jsonb(v)::text,''order by id))from private.vote_intervals v)votes from private.projects p;
select is(pg_temp.board('month',0,'2026-12-31T18:29:59.999999Z')#>>'{period,startsAt}','2026-11-30T18:30:00+00:00','December starts from trusted observation');
select is(pg_temp.board('month',0,'2026-12-31T18:30:00Z')#>>'{period,startsAt}','2026-12-31T18:30:00+00:00','January switches at IST midnight by read alone');
select is(pg_temp.board('year',0,'2026-12-31T18:30:00Z')#>>'{period,startsAt}','2026-12-31T18:30:00+00:00','year switches at same exact instant');
select is(pg_temp.board('week',0,'2026-12-31T18:29:59.999999Z')->'period',pg_temp.board('week',0,'2026-12-31T18:30:00Z')->'period','year pair remains in same Monday week');
select is(pg_temp.board('week',0,'2027-01-03T18:29:59.999999Z')#>>'{period,startsAt}','2026-12-27T18:30:00+00:00','old week one microsecond before Monday');
select is(pg_temp.board('week',0,'2027-01-03T18:30:00Z')#>>'{period,startsAt}','2027-01-03T18:30:00+00:00','new week exact Monday without task');
select is(pg_temp.board('month',0,'2028-02-29T18:29:59.999999Z')#>>'{period,endsAt}','2028-02-29T18:30:00+00:00','leap month end computed on read');
select is(pg_temp.board('month',0,'2028-02-29T18:30:00Z')#>>'{period,startsAt}','2028-02-29T18:30:00+00:00','leap transition needs no persisted rollover');
select is(md5(string_agg(to_jsonb(p)::text,''order by id)),(select projects from fingerprint),'rollover reads preserve publication rows')from private.projects p;
select is(md5(string_agg(to_jsonb(v)::text,''order by id)),(select votes from fingerprint),'rollover reads preserve interval rows')from private.vote_intervals v;
-- Fourteen independently specified historical wins prove a nonempty second award page.
select pg_temp.project(501+w*5+p,case when p=0 then 1 else 2 end,'Page award '||w||'/'||p,'2026-01-05T00:00Z'::timestamptz+w*interval'7 days'+p*interval'1 second')from generate_series(0,13)w cross join generate_series(0,4)p;
select pg_temp.vote(501+w*5+p,voter,'2026-01-05T01:00Z'::timestamptz+w*interval'7 days')from generate_series(0,13)w cross join generate_series(0,4)p cross join lateral generate_series(111,120-p)voter;
create temp table award_pages as select page,private.maker_recognition(pg_temp.gid(1),page,'2027-01-04T00:00:08Z',null)value from generate_series(0,1)page;
select is(value->>'totalAwards','14','fourteen hand-specified weekly wins')from award_pages where page=0;
select is(jsonb_array_length(value->'awards'),10,'first award page bounded at ten')from award_pages where page=0;
select is(jsonb_array_length(value->'awards'),4,'second award page contains remaining four')from award_pages where page=1;
select is(value->>'nextPage','1','first award page links to one')from award_pages where page=0;
select is(value->'nextPage','null'::jsonb,'last award page has no next link')from award_pages where page=1;
select is((select count(distinct a->>'projectId')from award_pages cross join lateral jsonb_array_elements(value->'awards')a),14::bigint,'award pages are disjoint');
select is((select string_agg(right(a->>'projectId',12)::integer::text,','order by page,ordinality)from award_pages cross join lateral jsonb_array_elements(value->'awards')with ordinality t(a,ordinality)),'566,561,556,551,546,541,536,531,526,521,516,511,506,501','profile award order matches newest-to-oldest hand calculation');
select *from finish();
rollback;
