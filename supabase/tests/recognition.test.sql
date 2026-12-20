begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
grant usage on schema extensions to anon,authenticated;
grant execute on all functions in schema extensions to anon,authenticated;
select no_plan();
create function pg_temp.uid(n integer)returns uuid language sql immutable as $$select('00000000-0000-4000-8000-000000007'||lpad(n::text,3,'0'))::uuid;$$;
create function pg_temp.gid(n integer)returns text language sql immutable as $$select '900000000007'||lpad(n::text,3,'0');$$;
create function pg_temp.pid(n integer)returns uuid language sql immutable as $$select('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;$$;
insert into auth.users(id,raw_app_meta_data)select pg_temp.uid(n),'{"provider":"github","providers":["github"]}'from generate_series(1,330)n;
insert into auth.identities(id,user_id,provider,provider_id,identity_data)select gen_random_uuid(),pg_temp.uid(n),'github',pg_temp.gid(n),jsonb_build_object('sub',pg_temp.gid(n),'user_name','recognition-fixture-'||n)from generate_series(1,330)n;
insert into public.profiles(github_id,github_username,display_name)select pg_temp.gid(n),'recognition-fixture-'||n,'Maker '||n from generate_series(1,330)n;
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
create function pg_temp.makers()returns jsonb language sql as $$select private.maker_rankings('week',1,0,'2027-01-03T18:30:00Z');$$;
create function pg_temp.award(kind text,stamp timestamptz)returns jsonb language sql as $$select private.project_rankings(kind,1,0,stamp)->'award';$$;
create function pg_temp.recognition(maker integer)returns jsonb language sql as $$select private.lifetime_recognition(pg_temp.uid(maker),'2027-07-01T00:00:00Z');$$;

-- 7A C: overlap and top-five union; all expectations are literals.
select pg_temp.project(1,1,'Overlap A','2026-12-28T00:00:00Z');
select pg_temp.project(2,1,'Overlap B','2026-12-28T00:00:00Z');
select pg_temp.vote(1,n,'2026-12-28T01:00:00Z')from generate_series(10,21)n;
select pg_temp.vote(2,n,'2026-12-28T01:00:00Z')from generate_series(17,24)n;
select is(pg_temp.makers()#>>'{makers,0,supporters}','15','7A C union 12+8-5=15, not 20');
select is(pg_temp.makers()#>>'{makers,0,fiveSupportProjects}','2','two selected projects meet five supporters');
select is(pg_temp.makers()#>>'{makers,0,tier}','purple','overlap alone earns no lifetime tier');
select pg_temp.project(3,1,'Third','2026-12-28T00:00:00Z');select pg_temp.vote(3,n,'2026-12-28T01:00:00Z')from generate_series(10,19)n;
select pg_temp.project(4,1,'Fourth','2026-12-28T00:00:00Z');select pg_temp.vote(4,n,'2026-12-28T01:00:00Z')from generate_series(10,18)n;
select pg_temp.project(5,1,'Fifth','2026-12-28T00:00:00Z');select pg_temp.vote(5,n,'2026-12-28T01:00:00Z')from generate_series(10,17)n;
select pg_temp.project(6,1,'Sixth','2026-12-28T00:00:00Z');select pg_temp.vote(6,n,'2026-12-28T01:00:00Z')from generate_series(29,35)n;
-- Replace the overlap set with the frozen nested 11-voter second project.
delete from private.vote_intervals where project_id=pg_temp.pid(2);
select pg_temp.vote(2,n,'2026-12-28T01:00:00Z')from generate_series(10,20)n;
select is(pg_temp.makers()#>>'{makers,0,supporters}','12','7A C only top five contribute, sixth excluded');
select is(jsonb_array_length(pg_temp.makers()#>'{makers,0,projects}'),5,'exactly five selected');
select is(pg_temp.makers()#>>'{makers,0,projects,4,projectId}',pg_temp.pid(5)::text,'fifth by score and stable ID');
select pg_temp.vote(6,36,'2026-12-28T01:00:00Z');
select is(pg_temp.makers()#>>'{makers,0,supporters}','12','tied sixth loses by project ID');
select pg_temp.project(7,1,'Earlier tied fifth','2026-12-27T23:59:59Z');select pg_temp.vote(7,n,'2026-12-28T01:00:00Z')from generate_series(29,36)n;
select is(pg_temp.makers()#>>'{makers,0,supporters}','20','earlier tied fifth changes union to 20');
select is(pg_temp.makers()#>>'{makers,0,projects,4,projectId}',pg_temp.pid(7)::text,'publication tie-break used before project ID');

-- Maker ties isolated in another week.
select pg_temp.project(11,2,'Two projects A','2027-01-04T00:00:00Z');select pg_temp.vote(11,n,'2027-01-04T01:00:00Z')from generate_series(10,14)n;
select pg_temp.project(12,2,'Two projects B','2027-01-04T00:00:00Z');select pg_temp.vote(12,n,'2027-01-04T01:00:00Z')from generate_series(15,19)n;
select pg_temp.project(13,3,'One project','2027-01-04T00:00:00Z');select pg_temp.vote(13,n,'2027-01-04T01:00:00Z')from generate_series(20,29)n;
select is(private.maker_rankings('week',1,0,'2027-01-10T18:30:00Z')#>>'{makers,0,makerGithubId}',pg_temp.gid(2),'equal unions: more selected projects with five supporters wins');
update private.projects set visibility='hidden'where id=pg_temp.pid(12);
select pg_temp.vote(11,n,'2027-01-04T01:00:00Z')from generate_series(15,19)n;
select is(private.maker_rankings('week',1,0,'2027-01-10T18:30:00Z')#>>'{makers,0,makerGithubId}',pg_temp.gid(2),'equal count/publication: stable maker ID wins');
select pg_temp.project(14,3,'Earlier publication','2027-01-03T23:59:59Z');select pg_temp.vote(14,n,'2027-01-04T01:00:00Z')from generate_series(20,29)n;
select is(private.maker_rankings('week',1,0,'2027-01-10T18:30:00Z')#>>'{makers,0,makerGithubId}',pg_temp.gid(3),'earlier selected publication wins maker tie');

-- 7A D: three exact badge thresholds and one below, provisional and scored-count minima.
create function pg_temp.badge_case(kind text,first_project integer,minimum integer,stamp timestamptz)returns void language plpgsql as $$
declare n integer;begin
 for n in 0..4 loop
  perform pg_temp.project(first_project+n,n+4,'Award '||n,stamp);
  perform pg_temp.vote(first_project+n,voter,stamp+interval '1 hour')from generate_series(10,case when n=0 then 10+minimum-2 else 17-n end)voter;
 end loop;
end;$$;
select pg_temp.badge_case('week',100,10,'2027-02-01T00:00:00Z');
select pg_temp.badge_case('month',110,25,'2027-03-01T00:00:00Z');
select pg_temp.badge_case('year',120,50,'2028-01-01T00:00:00Z');
select is(pg_temp.award('week','2027-02-07T18:30:00Z'),'null'::jsonb,'Week minimum minus one earns no badge');
select is(pg_temp.award('month','2027-03-31T18:30:00Z'),'null'::jsonb,'Month minimum minus one earns no badge');
select is(pg_temp.award('year','2028-12-31T18:30:00Z'),'null'::jsonb,'Year minimum minus one earns no badge');
select pg_temp.vote(100,19,'2027-02-01T01:00:00Z');select pg_temp.vote(110,34,'2027-03-01T01:00:00Z');select pg_temp.vote(120,59,'2028-01-01T01:00:00Z');
select is(pg_temp.award('week','2027-02-07T18:30:00Z')->>'votes','10','Week threshold exact');
select is(pg_temp.award('month','2027-03-31T18:30:00Z')->>'votes','25','Month threshold exact');
select is(pg_temp.award('year','2028-12-31T18:30:00Z')->>'votes','50','Year threshold exact');
select is(private.project_rankings('week',0,0,'2027-02-07T18:29:59.999999Z')->'award','null'::jsonb,'qualified weekly leader gets no provisional badge');
select is(private.project_rankings('month',0,0,'2027-03-31T18:29:59.999999Z')->'award','null'::jsonb,'qualified monthly leader gets no provisional badge');
select is(private.project_rankings('year',0,0,'2028-12-31T18:29:59.999999Z')->'award','null'::jsonb,'qualified yearly leader gets no provisional badge');
update private.projects set visibility='hidden'where id in(pg_temp.pid(104),pg_temp.pid(114),pg_temp.pid(124));
select is(pg_temp.award('week','2027-02-07T18:30:00Z'),'null'::jsonb,'four scored projects cannot award Week badge');
select is(pg_temp.award('month','2027-03-31T18:30:00Z'),'null'::jsonb,'four scored projects cannot award Month badge');
select is(pg_temp.award('year','2028-12-31T18:30:00Z'),'null'::jsonb,'four scored projects cannot award Year badge');
update private.projects set visibility='visible'where id in(pg_temp.pid(104),pg_temp.pid(114),pg_temp.pid(124));

-- Six projects in one cohort permit a real successor after withdrawal/suspension.
select pg_temp.project(200+n,n+1,'Correction '||n,'2026-12-28T00:00:00Z')from generate_series(0,5)n;
select pg_temp.vote(200+n,voter,'2026-12-28T01:00:00Z')from generate_series(0,5)n cross join lateral generate_series(10,69-n*5)voter;
select is(pg_temp.award('week','2027-01-03T18:30:00Z')->>'projectId',pg_temp.pid(200)::text,'initial Week award winner');
select is(pg_temp.award('month','2026-12-31T18:30:00Z')->>'projectId',pg_temp.pid(200)::text,'initial Month award winner');
select is(pg_temp.award('year','2026-12-31T18:30:00Z')->>'projectId',pg_temp.pid(200)::text,'initial Year award winner');
update private.projects set state='withdrawn'where id=pg_temp.pid(200);
select is(pg_temp.award('week','2027-01-03T18:30:00Z')->>'projectId',pg_temp.pid(201)::text,'withdrawal reassigns Week award');
select is(pg_temp.award('month','2026-12-31T18:30:00Z')->>'projectId',pg_temp.pid(201)::text,'withdrawal reassigns Month award');
select is(pg_temp.award('year','2026-12-31T18:30:00Z')->>'projectId',pg_temp.pid(201)::text,'withdrawal reassigns Year award');
select ok(exists(select 1 from jsonb_array_elements(private.maker_recognition(pg_temp.gid(2),0,'2027-01-04T00:00:00Z',null)->'awards')a where a->>'projectId'=pg_temp.pid(201)::text and a->>'type'='week'),'successor profile shows badge provenance');
update private.projects set state='published'where id=pg_temp.pid(200);
update private.accounts set status='suspended'where auth_user_id=pg_temp.uid(1);
select is(pg_temp.award('week','2027-01-03T18:30:00Z')->>'projectId',pg_temp.pid(201)::text,'maker suspension moves Week award');
select is(pg_temp.award('month','2026-12-31T18:30:00Z')->>'projectId',pg_temp.pid(201)::text,'maker suspension moves Month award');
select is(pg_temp.award('year','2026-12-31T18:30:00Z')->>'projectId',pg_temp.pid(201)::text,'maker suspension moves Year award');
select is(private.maker_recognition(pg_temp.gid(1),0,'2027-01-04T00:00:00Z',null),null::jsonb,'suspended maker has no public recognition');
update private.accounts set status='active'where auth_user_id=pg_temp.uid(1);
select is(pg_temp.award('week','2027-01-03T18:30:00Z')->>'projectId',pg_temp.pid(200)::text,'reinstatement recomputes original winner');

-- 7A E literal tier recipes, one fresh maker per threshold variant.
create function pg_temp.tier_fixture(maker integer,gold boolean,variant text)returns void language plpgsql as $$
declare n integer;project_count integer;pid integer;stamp timestamptz;first_voter integer;last_voter integer;voter integer;author integer;
begin
 update private.accounts set activated_at=case when gold then '2027-01-02T00:00:00Z'::timestamptz else '2027-05-02T00:00:00Z'::timestamptz end+case when variant='days' then interval '1 microsecond'else interval '0'end where auth_user_id=pg_temp.uid(maker);
 project_count:=case when gold then 5 else 3 end-case when variant='projects'then 1 else 0 end;
 for n in 1..project_count loop
  pid:=maker*10+n;
  stamp:=case when gold then(array['2027-01-03T00:00:00Z','2027-02-01T00:00:00Z','2027-03-01T00:00:00Z','2027-04-01T00:00:00Z','2027-04-02T00:00:00Z']::timestamptz[])[n]
   else(array['2027-05-02T01:00:00Z','2027-05-03T01:00:00Z','2027-06-01T01:00:00Z']::timestamptz[])[n]end;
  if variant='months'then
   if gold and n>=4 then stamp:=('2027-03-01T00:00:00Z'::timestamptz+(n-3)*interval '1 day');
   elsif not gold and n=3 then stamp:='2027-05-04T01:00:00Z';end if;
  end if;
  perform pg_temp.project(pid,maker,'Tier project '||n,stamp);
  first_voter:=case when gold then(array[10,40,70,100,120])[n]else(array[10,25,35])[n]end;
  last_voter:=first_voter+case when gold then 39 else 14 end;
  for voter in first_voter..last_voter loop
   if n=(case when gold then 5 else 3 end) and voter=last_voter and variant in('votes','supporters')then
    if variant='supporters'then perform pg_temp.vote(pid,10,stamp+interval '1 hour');end if;
   else perform pg_temp.vote(pid,voter,stamp+interval '1 hour');end if;
  end loop;
  for author in 201..(case when gold then 208 else 203 end) loop
   if n=(case when gold then 5 else 3 end) and author=(case when gold then 208 else 203 end) and variant in('feedback','duplicate_feedback')then
    if variant='duplicate_feedback'then perform pg_temp.feedback(pid,202,stamp+interval '1 hour');end if;
   else perform pg_temp.feedback(pid,author,stamp+interval '1 hour');end if;
  end loop;
 end loop;
end;$$;
create temporary table golden(maker integer,gold boolean,variant text,expected text,projects integer,supporters integer);
insert into golden values
 (300,false,'baseline','green',3,40),(301,false,'days','purple',3,40),(302,false,'projects','purple',2,30),(303,false,'votes','purple',2,30),
 (304,false,'feedback','purple',2,30),(305,false,'supporters','purple',3,39),(306,false,'months','purple',3,40),(307,false,'duplicate_feedback','purple',2,30),
 (310,true,'baseline','gold',5,150),(311,true,'days','green',5,150),(312,true,'projects','green',4,130),(313,true,'votes','green',4,130),
 (314,true,'feedback','green',4,130),(315,true,'supporters','green',5,149),(316,true,'months','green',5,150);
select pg_temp.tier_fixture(maker,gold,variant)from golden;
create temporary table observed as select maker,pg_temp.recognition(maker)as result from golden;
select is(result->>'tier',expected,'7A E '||case when gold then'Gold'else'Green'end||' '||variant||' highest tier')from golden join observed using(maker);
select is((result#>>array['progress',case when gold then'gold'else'green'end,'projects'])::integer,projects,'7A E '||maker||' qualifying projects')from golden join observed using(maker);
select is((result#>>array['progress',case when gold then'gold'else'green'end,'supporters'])::integer,supporters,'7A E '||maker||' union count')from golden join observed using(maker);
select is(pg_temp.recognition(300)#>>'{progress,days}','60','60 elapsed days exact');
select is(pg_temp.recognition(301)#>>'{progress,days}','59','60 days minus one microsecond');
select is(pg_temp.recognition(310)#>>'{progress,days}','180','180 elapsed days exact');
select is(pg_temp.recognition(311)#>>'{progress,days}','179','180 days minus one microsecond');
update private.projects set visibility='hidden'where id=pg_temp.pid(3003);
select is(pg_temp.recognition(300)->>'tier','purple','hidden qualifying project revokes Green');
update private.projects set visibility='visible'where id=pg_temp.pid(3003);
select is(pg_temp.recognition(300)->>'tier','green','restoration re-earns Green from facts');
update private.vote_intervals set invalidated=true where project_id=pg_temp.pid(3105)and voter_id=pg_temp.uid(159);
select is(pg_temp.recognition(310)->>'tier','green','fraud correction revokes Gold');
update private.vote_intervals set invalidated=false where project_id=pg_temp.pid(3105)and voter_id=pg_temp.uid(159);
select is(pg_temp.recognition(310)->>'tier','gold','reversed fraud correction re-earns Gold');
update private.accounts set status='suspended'where auth_user_id=pg_temp.uid(203);
select is(pg_temp.recognition(300)->>'tier','purple','suspended feedback author cannot qualify project');
update private.accounts set status='active'where auth_user_id=pg_temp.uid(203);

select pg_temp.project(900,9,'Million external stars','2026-12-28T00:00:00Z');
insert into private.repository_cache(repository_id,snapshot,checked_at)values('1000900','{"repositoryId":"1000900","canonicalUrl":"https://github.com/fixture/recognition900","fullName":"fixture/recognition900","description":"Synthetic established repository","language":"TypeScript","stars":1000000,"pushedAt":"2026-12-01T00:00:00Z","fork":false,"archived":false}',clock_timestamp());
update private.projects set repository_id='1000900'where id=pg_temp.pid(900);
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.makers()->'makers')m where m->>'makerGithubId'=pg_temp.gid(9)),'million-star external project with zero Tryit supporters earns no maker rank');
select is(pg_temp.recognition(9)->>'tier','purple','old established external developer stays Purple without Tryit evidence');
select is((select snapshot->>'stars'from private.repository_cache where repository_id='1000900'),'1000000','external popularity fixture is real cache data');
select is(private.maker_recognition(pg_temp.gid(300),0,'2027-07-01T00:00:00Z',null)->'progress','null'::jsonb,'public recognition never includes progress');
select ok(private.maker_recognition(pg_temp.gid(300),0,'2027-07-01T00:00:00Z',pg_temp.uid(300))->'progress' is distinct from 'null'::jsonb,'verified owner receives progress');
select is(private.maker_recognition(pg_temp.gid(300),0,'2027-07-01T00:00:00Z',pg_temp.uid(301))->'progress','null'::jsonb,'peer receives no progress');
select ok(not has_function_privilege('anon','private.lifetime_recognition(uuid,timestamptz)','EXECUTE'),'guest cannot call private clock/owner helper');
select ok(not has_function_privilege('authenticated','private.maker_recognition(text,integer,timestamptz,uuid)','EXECUTE'),'member cannot forge owner or clock');
select ok(not has_function_privilege('service_role','private.ranking_supporters(timestamptz,timestamptz,timestamptz,uuid)','EXECUTE'),'service role cannot read supporter identities');
set local request.jwt.claims='{"role":"anon"}';set local role anon;
select lives_ok($$select public.get_maker_rankings('{"period":"week","offset":0,"page":0}')$$,'guest public maker read');
select is(public.get_maker_recognition('{"githubId":"900000000007300","page":0}')->'progress','null'::jsonb,'actual public RPC strips progress');
select throws_ok($$select public.get_maker_recognition('{"githubId":"900000000007300","page":0,"owner":true}')$$,'22023',null,'caller cannot supply owner');
select throws_ok($$select public.get_maker_rankings('{"period":"week","offset":0,"page":0,"asOf":"2027-01-01"}')$$,'22023',null,'caller cannot supply maker clock');
select throws_ok($$select public.get_maker_rankings('{"period":"day","offset":0,"page":0}')$$,'22023',null,'invalid maker period denied');
select throws_ok($$select public.get_maker_rankings('{"period":"week","offset":-1,"page":0}')$$,'22023',null,'future maker period denied');
select throws_ok($$select public.get_maker_recognition('{"githubId":"bad","page":0}')$$,'22023',null,'invalid public identity denied');
select throws_ok($$select public.get_maker_recognition('{"githubId":"900000000007300","page":5000}')$$,'22023',null,'unbounded award page denied');
reset role;
insert into auth.sessions(id,user_id,aal)values('20000000-0000-4000-8000-000000007300',pg_temp.uid(300),'aal1'),('20000000-0000-4000-8000-000000007301',pg_temp.uid(301),'aal1');
create function pg_temp.actor(n integer)returns void language plpgsql as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(n),'role','authenticated','exp',extract(epoch from now())::bigint+3600,'session_id',('20000000-0000-4000-8000-000000007'||lpad(n::text,3,'0'))::uuid,
 'amr','[{"method":"oauth"}]'::jsonb,'app_metadata','{"provider":"github","providers":["github"]}'::jsonb)::text,true);
end;$$;
grant execute on function pg_temp.actor(integer),pg_temp.uid(integer)to authenticated;
select pg_temp.actor(300);set local role authenticated;
select ok(public.get_maker_recognition('{"githubId":"900000000007300","page":0}')->'progress'is distinct from'null'::jsonb,'actual verified owner RPC includes progress');
select is(public.get_maker_recognition('{"githubId":"900000000007301","page":0}')->'progress','null'::jsonb,'authenticated owner cannot read peer progress');
select pg_temp.actor(301);
select is(public.get_maker_recognition('{"githubId":"900000000007300","page":0}')->'progress','null'::jsonb,'authenticated peer cannot read owner progress');
reset role;
update private.accounts set status='suspended'where auth_user_id=pg_temp.uid(300);
select pg_temp.actor(300);set local role authenticated;
select throws_ok($$select public.get_maker_recognition('{"githubId":"900000000007300","page":0}')$$,'42501',null,'suspended owner session denied recognition/progress');
reset role;update private.accounts set status='pending'where auth_user_id=pg_temp.uid(300);
set local role authenticated;
select throws_ok($$select public.get_maker_recognition('{"githubId":"900000000007300","page":0}')$$,'42501',null,'pending owner session denied recognition/progress');
reset role;update private.accounts set status='active'where auth_user_id=pg_temp.uid(300);
select *from finish();
rollback;
