begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
grant usage on schema extensions to anon,authenticated;
grant execute on all functions in schema extensions to anon,authenticated;
select no_plan();
create function pg_temp.uid(n integer) returns uuid language sql immutable as $$select ('00000000-0000-4000-8000-000000008'||lpad(n::text,3,'0'))::uuid;$$;
create function pg_temp.pid(n integer) returns uuid language sql immutable as $$select ('30000000-0000-4000-8000-000000008'||lpad(n::text,3,'0'))::uuid;$$;
create function pg_temp.add_project(n integer,title text,stamp timestamptz) returns void language sql as $$
 insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at)
 values(pg_temp.pid(n),pg_temp.uid(1),'900000000008001',decode('01','hex'),'published',title,'Synthetic ranking demo','Synthetic ranking description',
 'https://demo.example.com/rank'||n,'https://github.com/fixture/rank'||n,decode(md5('rank-repo'||n),'hex'),decode(md5('rank-demo'||n),'hex'),stamp);
$$;
create function pg_temp.vote(project integer,voter integer,stamp timestamptz,removed timestamptz default null) returns void language plpgsql as $$
begin
 insert into private.vote_pairs(project_id,voter_id) values(pg_temp.pid(project),pg_temp.uid(voter)) on conflict do nothing;
 insert into private.vote_intervals(project_id,voter_id,cast_at,removed_at) values(pg_temp.pid(project),pg_temp.uid(voter),stamp,removed);
end;$$;
create function pg_temp.board(period text,ago integer,stamp timestamptz,page integer default 0) returns jsonb language sql as $$
 select private.project_rankings(period,ago,page,stamp);
$$;
create function pg_temp.summary(period text,ago integer,stamp timestamptz) returns jsonb language sql as $$
 select coalesce(jsonb_agg(jsonb_build_array(row->>'title',(row->>'votes')::integer) order by (row->>'rank')::integer),'[]')
 from jsonb_array_elements(pg_temp.board(period,ago,stamp)->'projects') row;
$$;
create function pg_temp.score(n integer,period text,ago integer,stamp timestamptz) returns integer language sql as $$
 select coalesce((select (row->>'votes')::integer from jsonb_array_elements(pg_temp.board(period,ago,stamp)->'projects')row where row->>'projectId'=pg_temp.pid(n)::text),0);
$$;
do $$declare n integer;u uuid;s uuid;github text;begin
 for n in 1..9 loop
  u:=pg_temp.uid(n);s:=('20000000-0000-4000-8000-000000008'||lpad(n::text,3,'0'))::uuid;github:='900000000008'||lpad(n::text,3,'0');
  insert into auth.users(id,raw_app_meta_data) values(u,'{"provider":"github","providers":["github"]}');
  insert into auth.identities(id,user_id,provider,provider_id,identity_data) values(gen_random_uuid(),u,'github',github,jsonb_build_object('sub',github,'user_name','ranking-fixture-'||n));
  insert into auth.sessions(id,user_id,aal) values(s,u,'aal1');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','exp',extract(epoch from now())::bigint+3600,'session_id',s,
   'amr','[{"method":"oauth"}]'::jsonb,'app_metadata','{"provider":"github","providers":["github"]}'::jsonb)::text,true);
  perform public.activate_github_account();
 end loop;
end$$;
select pg_temp.add_project(1,'A','2026-12-31T18:29:00Z');
select pg_temp.add_project(2,'B','2026-12-31T18:30:00Z');
select pg_temp.vote(1,2,'2026-12-31T18:29:10Z');
select pg_temp.vote(1,3,'2026-12-31T18:29:20Z','2026-12-31T18:30:00Z');
select pg_temp.vote(1,4,'2026-12-31T18:29:30Z','2026-12-31T18:29:59.999999Z');
select pg_temp.vote(2,2,'2026-12-31T18:30:00Z');
select pg_temp.vote(2,5,'2026-12-31T18:30:01Z');
select pg_temp.vote(2,6,'2026-12-31T18:30:02Z');
select pg_temp.vote(2,7,'2026-12-31T18:30:03Z');

-- Literal expectations from the pre-SQL 7A table. No scoring helper derives them.
create temporary table golden(name text,period text,ago integer,stamp timestamptz,expected jsonb);
insert into golden values
 ('7A A week before rollover','week',0,'2026-12-31T18:29:59.999998Z','[["A",3]]'),
 ('7A A month before rollover','month',0,'2026-12-31T18:29:59.999998Z','[["A",3]]'),
 ('7A A year before rollover','year',0,'2026-12-31T18:29:59.999998Z','[["A",3]]'),
 ('7A exact removal counts in December','month',1,'2026-12-31T18:30:00Z','[["A",2]]'),
 ('7A exact removal counts in 2026','year',1,'2026-12-31T18:30:00Z','[["A",2]]'),
 ('7A new month includes exact-start publication and cast','month',0,'2026-12-31T18:30:00Z','[["B",1]]'),
 ('7A new year includes exact-start publication and cast','year',0,'2026-12-31T18:30:00Z','[["B",1]]'),
 ('7A shared live week excludes already removed votes','week',0,'2026-12-31T18:30:00Z','[["A",1],["B",1]]'),
 ('7A week just before close','week',0,'2027-01-03T18:29:59.999999Z','[["B",4],["A",1]]'),
 ('7A closed shared week','week',1,'2027-01-03T18:30:00Z','[["B",4],["A",1]]'),
 ('7A new empty week','week',0,'2027-01-03T18:30:00Z','[]'),
 ('7A closed January','month',1,'2027-01-31T18:30:00Z','[["B",4]]'),
 ('7A closed 2027','year',1,'2027-12-31T18:30:00Z','[["B",4]]');
select is(pg_temp.summary(period,ago,stamp),expected,name) from golden;
select is((pg_temp.board('week',0,'2026-12-31T18:30:00Z')#>>'{period,startsAt}')::timestamptz,'2026-12-27T18:30:00Z'::timestamptz,'Monday IST week starts on Sunday UTC');
select is((pg_temp.board('week',0,'2026-12-31T18:30:00Z')#>>'{period,endsAt}')::timestamptz,'2027-01-03T18:30:00Z'::timestamptz,'same week crosses calendar year');
select is(pg_temp.board('year',1,'2027-12-31T18:30:00Z')#>>'{winner,title}','B','annual winner named without badge thresholds');
select is(pg_temp.board('week',0,'2027-01-03T18:30:00Z')->'winner','null'::jsonb,'no manufactured winner for empty period');
select is(pg_temp.board('month',0,'2026-12-31T18:29:59.999999Z')#>>'{period,closed}','false','provisional before end');
select is(pg_temp.board('month',1,'2026-12-31T18:30:00Z')#>>'{period,closed}','true','closed at exact end');
select is(pg_temp.board('week',0,'2027-01-03T18:30:00Z')#>>'{period,next}',null,'no future navigation');
select is(pg_temp.board('week',1,'2027-01-03T18:30:00Z')#>>'{period,next}','0','past board returns current navigation');

update private.vote_intervals set removed_at='2027-01-03T18:30:00.000001Z' where project_id=pg_temp.pid(1) and voter_id=pg_temp.uid(2);
select is(pg_temp.score(1,'week',1,'2027-01-03T18:30:00.000002Z'),1,'7A late undo preserves closed week');
select is(pg_temp.score(1,'month',1,'2027-01-03T18:30:00.000002Z'),2,'7A late undo preserves December cutoff');
select pg_temp.add_project(3,'Cutoff cast','2026-12-31T18:29:00Z');
select pg_temp.vote(3,5,'2026-12-31T18:30:00Z');
select is(pg_temp.score(3,'month',1,'2027-01-03T18:30:00Z'),0,'7A cast at cutoff cannot enter old month');
select is(pg_temp.score(3,'week',1,'2027-01-03T18:30:00Z'),1,'7A later vote still counts in original publication week');
select is(pg_temp.score(3,'month',0,'2027-01-03T18:30:00Z'),0,'vote cannot move old publication into new month');
select pg_temp.add_project(4,'Recast','2026-12-28T00:00:00Z');
select pg_temp.vote(4,2,'2026-12-28T01:00:00Z','2026-12-29T01:00:00Z');
select pg_temp.vote(4,2,'2026-12-30T01:00:00Z','2027-01-03T18:30:00Z');
select pg_temp.vote(4,2,'2027-01-03T18:30:00Z');
select is(pg_temp.score(4,'week',1,'2027-01-03T18:30:00Z'),1,'7A adjacent recast intervals deduplicate supporter');
select is(pg_temp.score(4,'week',0,'2026-12-29T02:00:00Z'),0,'7A gap between intervals is empty');
select pg_temp.vote(4,1,'2026-12-28T01:00:00Z');
select is(pg_temp.score(4,'week',1,'2027-01-03T18:30:00Z'),1,'self vote adds zero even in closed history');

update private.vote_intervals set invalidated=true where project_id=pg_temp.pid(2) and voter_id=pg_temp.uid(2);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),3,'later fraud correction removes historical credit');
update private.vote_intervals set invalidated=false where project_id=pg_temp.pid(2);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),4,'reversed invalidation restores historical credit');
update private.accounts set status='suspended' where auth_user_id=pg_temp.uid(5);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),3,'current voter suspension corrects past boards');
update private.accounts set status='pending' where auth_user_id=pg_temp.uid(5);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),3,'pending voter earns no historical credit');
update private.accounts set status='active' where auth_user_id=pg_temp.uid(5);
update private.projects set visibility='hidden' where id=pg_temp.pid(2);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),0,'hidden projects removed from past ranks');
update private.projects set visibility='removed' where id=pg_temp.pid(2);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),0,'removed projects excluded');
update private.projects set visibility='visible',state='withdrawn' where id=pg_temp.pid(2);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),0,'withdrawn projects excluded');
update private.projects set state='published',title='B edited',repository_url='https://github.com/fixture/renamed' where id=pg_temp.pid(2);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),4,'restored edited project re-enters original publication year');
select is((select first_published_at from private.projects where id=pg_temp.pid(2)),'2026-12-31T18:30:00Z'::timestamptz,'edits and restoration never reset publication');
select throws_ok($$update private.projects set first_published_at='2027-02-01T00:00:00Z' where id=pg_temp.pid(2)$$,'42501',null,'publication cannot be rewritten');
update private.accounts set status='suspended' where auth_user_id=pg_temp.uid(1);
select is(pg_temp.board('year',1,'2027-12-31T18:30:00Z')->'total','0'::jsonb,'suspended maker has no board credit');
update private.accounts set status='active' where auth_user_id=pg_temp.uid(1);
select is(pg_temp.score(2,'year',1,'2027-12-31T18:30:00Z'),4,'maker restoration recomputes facts');

-- Exact Monday and leap-day cases from 7A B, isolated by their publication cohorts.
select pg_temp.add_project(11,'w0','2027-01-03T18:29:59.999999Z');
select pg_temp.add_project(12,'w1','2027-01-03T18:30:00Z');
select pg_temp.add_project(13,'w2','2027-01-03T18:30:00.000001Z');
select pg_temp.vote(11,2,'2027-01-03T18:29:59.999999Z');
select pg_temp.vote(12,3,'2027-01-03T18:30:00Z');
select pg_temp.vote(13,4,'2027-01-03T18:30:00.000001Z');
select is(pg_temp.summary('week',0,'2027-01-03T18:30:00.000002Z'),'[["w1",1],["w2",1]]'::jsonb,'7A Monday at/plus exact microsecond ordering');
select is(pg_temp.score(11,'week',1,'2027-01-03T18:30:00.000002Z'),1,'7A Monday minus microsecond stays in prior week');
select pg_temp.add_project(20,'l0','2028-02-29T18:29:59.999999Z');
select pg_temp.add_project(21,'l1','2028-02-29T18:30:00Z');
select pg_temp.add_project(22,'l2','2028-02-29T18:30:00.000001Z');
select pg_temp.vote(20,2,'2028-02-29T18:29:59.999999Z');
select pg_temp.vote(21,3,'2028-02-29T18:30:00Z');
select pg_temp.vote(22,4,'2028-02-29T18:30:00.000001Z');
select is(pg_temp.summary('month',1,'2028-02-29T18:30:00.000002Z'),'[["l0",1]]'::jsonb,'7A leap February includes last microsecond');
select is(pg_temp.summary('month',0,'2028-02-29T18:30:00.000002Z'),'[["l1",1],["l2",1]]'::jsonb,'7A March boundary exact outputs');
select is(pg_temp.summary('week',0,'2028-02-29T18:30:00.000002Z'),'[["l0",1],["l1",1],["l2",1]]'::jsonb,'7A leap week spans month: publication then ID tie order');
select pg_temp.add_project(23,'ID last','2028-03-01T00:00:00Z');
select pg_temp.add_project(24,'ID first','2028-03-01T00:00:00Z');
select pg_temp.vote(23,2,'2028-03-01T01:00:00Z');
select pg_temp.vote(24,3,'2028-03-01T01:00:00Z');
select is(pg_temp.board('month',0,'2028-03-01T02:00:00Z')#>>'{projects,2,title}','ID last','equal-score same-publication tie uses stable ID, not title');

-- One server-timed public request, bounded pagination, no caller clock override or voter identity.
select pg_temp.add_project(30,'Live',clock_timestamp()-interval '2 seconds');
select pg_temp.vote(30,2,clock_timestamp()-interval '1 second');
select ok(has_function_privilege('anon','public.get_project_rankings(jsonb)','EXECUTE'),'public board readable by guest');
select ok(not has_function_privilege('anon','private.project_rankings(text,integer,integer,timestamptz)','EXECUTE'),'guest cannot freeze the trusted clock');
select ok(not has_function_privilege('authenticated','private.project_rankings(text,integer,integer,timestamptz)','EXECUTE'),'member cannot freeze the trusted clock');
select ok(not has_function_privilege('service_role','private.project_rankings(text,integer,integer,timestamptz)','EXECUTE'),'service role has no private helper grant');
set local role anon;
select lives_ok($$select public.get_project_rankings('{"period":"week","offset":0,"page":0}')$$,'guest uses public RPC');
select is(public.get_project_rankings('{"period":"week","offset":0,"page":0}')->>'timeZone','Asia/Kolkata','public period explicitly identifies timezone');
select ok(abs(extract(epoch from ((public.get_project_rankings('{"period":"week","offset":0,"page":0}')->>'asOf')::timestamptz-clock_timestamp())))<2,'asOf is the trusted server clock');
select throws_ok($$select public.get_project_rankings('{"period":"week","offset":0,"page":0,"asOf":"2027-01-04T00:00:00Z"}')$$,'22023',null,'caller cannot inject time');
select throws_ok($$select public.get_project_rankings('{"period":"day","offset":0,"page":0}')$$,'22023',null,'unknown period rejected');
select throws_ok($$select public.get_project_rankings('{"period":"week","offset":-1,"page":0}')$$,'22023',null,'future period rejected');
select throws_ok($$select public.get_project_rankings('{"period":"week","offset":0.5,"page":0}')$$,'22023',null,'fractional period rejected');
select throws_ok($$select public.get_project_rankings('{"period":"week","offset":1201,"page":0}')$$,'22023',null,'unbounded period rejected');
select throws_ok($$select public.get_project_rankings('{"period":"week","offset":0,"page":5000}')$$,'22023',null,'unbounded page rejected');
select throws_ok($$select public.get_project_rankings('{"period":"week","offset":null,"page":0}')$$,'22023',null,'null offset rejected');
select throws_ok($$select public.get_project_rankings('{"period":"week","offset":"0","page":0}')$$,'22023',null,'string offset rejected');
select throws_ok($$select public.get_project_rankings('{}')$$,'22023',null,'missing fields rejected');
select throws_ok($$select public.get_project_rankings('null')$$,'22023',null,'null input rejected');
select ok(current_setting('response.headers') like '%no-store%','RPC is not cacheable');
reset role;
select pg_temp.add_project(40+n,'Page '||n,'2029-01-01T00:00:00Z') from generate_series(1,25)n;
select pg_temp.vote(40+n,2,'2029-01-01T01:00:00Z') from generate_series(1,25)n;
select is(jsonb_array_length(pg_temp.board('year',1,'2029-12-31T18:30:00Z')->'projects'),20,'bounded first page of 25');
select is(pg_temp.board('year',1,'2029-12-31T18:30:00Z')->>'nextPage','1','server provides next page');
select is(jsonb_array_length(pg_temp.board('year',1,'2029-12-31T18:30:00Z',1)->'projects'),5,'remaining second page');
select is(pg_temp.board('year',1,'2029-12-31T18:30:00Z',1)#>>'{projects,0,rank}','21','SQL supplies absolute ranks on later pages');
select is(pg_temp.board('year',1,'2029-12-31T18:30:00Z',1)#>>'{winner,title}','Page 1','year winner remains available on second page');
select is(pg_temp.board('year',1,'2029-12-31T18:30:00Z',1)->'nextPage','null'::jsonb,'no fabricated next page');
select ok(not(pg_temp.board('year',1,'2029-12-31T18:30:00Z')::text ~ '(voter|owner_id|report|reason|email|auth_user_id|invalidated)'),'projection omits voter/private moderation facts');
set local timezone='America/New_York';
select is((pg_temp.board('month',1,'2027-01-03T18:30:00Z')#>>'{period,endsAt}')::timestamptz,'2026-12-31T18:30:00Z'::timestamptz,'session timezone cannot shift IST periods');
select * from finish();
rollback;
