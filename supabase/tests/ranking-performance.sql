-- Disposable synthetic scale only; the enclosing test transaction always rolls back.
-- Independent expectation model enumerates pair arithmetic, never ranking helpers.
begin;
set local statement_timeout='20s';
insert into auth.users(id,raw_app_meta_data)select('7d000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'{"provider":"github","providers":["github"]}'from generate_series(1,2064)n;
insert into auth.identities(id,user_id,provider,provider_id,identity_data)select gen_random_uuid(),('7d000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'github','900000000006'||lpad(n::text,4,'0'),jsonb_build_object('sub','900000000006'||lpad(n::text,4,'0'),'user_name','ranking-scale-'||n)from generate_series(1,2064)n;
insert into public.profiles(github_id,github_username,display_name)select'900000000006'||lpad(n::text,4,'0'),'ranking-scale-'||n,'Synthetic scale maker '||n from generate_series(1,2064)n;
insert into private.accounts(auth_user_id,github_id,activated_at)select('7d000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'900000000006'||lpad(n::text,4,'0'),'2026-01-01T00:00:00Z'from generate_series(1,2064)n;
insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,tags,live_url,repository_url,repository_key,demo_key,first_published_at)
select('4d000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,('7d000000-0000-4000-8000-'||lpad(((n-1)%64+1)::text,12,'0'))::uuid,'900000000006'||lpad(((n-1)%64+1)::text,4,'0'),sha256(convert_to('scale-maker-'||((n-1)%64+1),'UTF8')),
'published','Scale project '||n,'Synthetic bounded ranking','Synthetic multi-cohort ranking scale data',array['typescript'],'https://demo.example.com/scale-'||n,'https://github.com/fixture/scale-'||n,
sha256(convert_to('scale-repo-'||n,'UTF8')),sha256(convert_to('scale-demo-'||n,'UTF8')),
case when n<=200 then '2026-12-14T00:00:00Z'::timestamptz when n<=300 then '2026-12-07T00:00:00Z'::timestamptz when n<=350 then '2026-11-01T00:00:00Z'::timestamptz
else '2026-02-01T00:00:00Z'::timestamptz+((n-351)%9)*interval'1 month'end+n*interval'1 second'from generate_series(1,500)n;
insert into private.vote_pairs(project_id,voter_id)
select('4d000000-0000-4000-8000-'||lpad(p::text,12,'0'))::uuid,('7d000000-0000-4000-8000-'||lpad((65+(p*17+v*7)%2000)::text,12,'0'))::uuid from generate_series(1,500)p cross join lateral generate_series(1,10+p%40)v;
insert into private.vote_intervals(project_id,voter_id,cast_at,removed_at)
select v.project_id,v.voter_id,p.first_published_at+interval'30 seconds',p.first_published_at+interval'1 minute'
from private.vote_pairs v join private.projects p on p.id=v.project_id where right(v.voter_id::text,12)::bigint%3=0;
insert into private.vote_intervals(project_id,voter_id,cast_at,removed_at)
select v.project_id,v.voter_id,p.first_published_at+interval'2 minutes',case when right(v.voter_id::text,12)::bigint%11=0 then p.first_published_at+interval'3 minutes'else null end
from private.vote_pairs v join private.projects p on p.id=v.project_id;
insert into private.comments(id,project_id,author_id,body,created_at,updated_at)
select gen_random_uuid(),p.id,('7d000000-0000-4000-8000-'||lpad((65+((right(p.id::text,12)::integer)*13+v)%2000)::text,12,'0'))::uuid,
'Synthetic scale feedback',p.first_published_at+interval'4 minutes',p.first_published_at+interval'4 minutes'from private.projects p cross join generate_series(1,3)v;
update private.accounts set status='suspended'where auth_user_id in(select('7d000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid from generate_series(65,74)n);
update private.projects set state='withdrawn'where id in('4d000000-0000-4000-8000-000000000004','4d000000-0000-4000-8000-000000000005');
update private.projects set visibility='hidden'where id in('4d000000-0000-4000-8000-000000000006','4d000000-0000-4000-8000-000000000007');
analyze private.projects;analyze private.vote_intervals;analyze private.vote_pairs;analyze private.accounts;analyze private.comments;analyze auth.identities;analyze auth.users;analyze public.profiles;

create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();
set local statement_timeout='8s';
create temp table expected as
select p,((p-1)%64+1)maker,count(*)votes,array_agg(voter order by voter)voters from
(select p,65+(p*17+v*7)%2000 voter from generate_series(1,500)p cross join lateral generate_series(1,10+p%40)v)raw
where p not between 4 and 7 and voter not between 65 and 74 and voter%11<>0 group by p;
alter table expected add column published timestamptz;
update expected set published=(case when p<=200 then '2026-12-14T00:00Z'::timestamptz when p<=300 then '2026-12-07T00:00Z'::timestamptz when p<=350 then '2026-11-01T00:00Z'::timestamptz else '2026-02-01T00:00Z'::timestamptz+((p-351)%9)*interval'1 month'end)+p*interval'1 second';
create temp table boards(kind text,page integer,value jsonb);
insert into boards select kind,page,private.project_rankings(kind,0,page,'2026-12-15T12:00:00Z')from(values('week'),('year'))k(kind)cross join generate_series(0,1)page;
select is((select value->>'total'from boards where kind='week'and page=0),'196','196 eligible positive weekly projects');
select is((select value->>'total'from boards where kind='year'and page=0),'496','496 eligible positive yearly projects');
select is((select jsonb_agg(jsonb_build_array(right(row->>'projectId',12)::integer,(row->>'votes')::integer)order by(row->>'rank')::integer)from boards b cross join lateral jsonb_array_elements(value->'projects')row where b.kind=k.kind),
(select jsonb_agg(jsonb_build_array(p,votes)order by votes desc,published,p)from(select *from expected where k.kind='year'or p<=200 order by votes desc,published,p limit 40)e),k.kind||' first two pages match independent arithmetic model')from(values('week'),('year'))k(kind);
select is(jsonb_array_length(value->'projects'),20,kind||' page '||page||' bounded at twenty')from boards;
select is(value#>>'{projects,0,rank}','21',kind||' second page starts at server rank twenty-one')from boards where page=1;
select is(value->>'nextPage','2',kind||' second page retains bounded next navigation')from boards where page=1;
create temp table maker_boards(page integer,value jsonb);
insert into maker_boards select page,private.maker_rankings('week',0,page,'2026-12-15T12:00:00Z')from generate_series(0,1)page;
create temp table expected_makers as
with selected as(select *,row_number()over(partition by maker order by votes desc,published,p)pick from expected where p<=200),
unions as(select maker,count(distinct voter)supporters from selected cross join lateral unnest(voters)voter where pick<=5 group by maker),
facts as(select maker,count(*)filter(where votes>=5)five,min(p)earliest from selected where pick<=5 group by maker)
select u.*,f.five,f.earliest from unions u join facts f using(maker);
select is((select value->>'total'from maker_boards where page=0),'64','all sixty-four makers ranked');
select is((select jsonb_agg(jsonb_build_array(right(row->>'makerGithubId',4)::integer,(row->>'supporters')::integer)order by(row->>'rank')::integer)from maker_boards cross join lateral jsonb_array_elements(value->'makers')row),
(select jsonb_agg(jsonb_build_array(maker,supporters)order by supporters desc,five desc,earliest,maker)from(select *from expected_makers order by supporters desc,five desc,earliest,maker limit 40)e),'Makers first two pages match independent top-five union model');
select is(jsonb_array_length(value->'makers'),20,'Makers page '||page||' bounded at twenty')from maker_boards;
select is(value#>>'{makers,0,rank}','21','Makers second page continues server ranks')from maker_boards where page=1;
select is(private.maker_recognition('9000000000060001',0,'2026-12-15T12:00:00Z',null)->'progress','null'::jsonb,'scale profile never exposes owner progress to visitor');
select ok(jsonb_array_length(private.maker_recognition('9000000000060001',1,'2026-12-15T12:00:00Z',null)->'awards')<=10,'scale award pagination bounded at ten');
select throws_ok($$select private.maker_rankings('week',0,5000,'2026-12-15Z')$$,'22023',null,'unbounded maker page rejected');
select throws_ok($$select private.project_rankings('week',0,5000,'2026-12-15Z')$$,'22023',null,'unbounded project page rejected');
create function pg_temp.supporter_plan()returns jsonb language plpgsql as $$
declare body text;plan jsonb;
begin
 select prosrc into body from pg_proc where oid='private.ranking_supporters(timestamptz,timestamptz,timestamptz,uuid)'::regprocedure;
 body:=regexp_replace(body,'\mstart_at\M','$1','g');body:=regexp_replace(body,'\mend_at\M','$2','g');body:=regexp_replace(body,'\mas_of\M','$3','g');body:=regexp_replace(body,'\mmaker\M','$4','g');
 execute 'explain(analyze,buffers,timing off,format json)'||body into plan using '2026-12-13T18:30Z'::timestamptz,'2026-12-20T18:30Z'::timestamptz,'2026-12-15T12:00Z'::timestamptz,null::uuid;
 return plan;
end;$$;
create function pg_temp.account_plan()returns jsonb language plpgsql as $$
declare body text;plan jsonb;
begin
 select prosrc into body from pg_proc where oid='private.eligible_accounts(uuid[])'::regprocedure;
 body:=regexp_replace(body,'\mtargets\M','$1','g');
 execute 'explain(analyze,buffers,timing off,format json)'||body into plan using null::uuid[];
 return plan;
end;$$;
select diag('expanded account EXPLAIN (ANALYZE, BUFFERS): '||pg_temp.account_plan()::text);
create temp table measured_plan as select pg_temp.supporter_plan()value;
select ok((value#>>'{0,Execution Time}')::numeric<8000,'expanded actual supporter plan below unchanged eight-second cap')from measured_plan;
select is((value#>>'{0,Plan,Temp Written Blocks}')::integer,0,'supporter plan has no temporary disk spill')from measured_plan;
select diag('expanded supporter EXPLAIN (ANALYZE, BUFFERS): '||value::text)from measured_plan;
create function pg_temp.measure()returns setof text language plpgsql as $$
declare started timestamptz;sample integer;query text;
begin
 for sample in 1..3 loop
  foreach query in array array[
   'select private.project_rankings(''week'',0,0,''2026-12-15T12:00Z'')',
   'select private.project_rankings(''year'',0,0,''2026-12-15T12:00Z'')',
   'select private.maker_rankings(''week'',0,0,''2026-12-15T12:00Z'')',
   'select private.maker_rankings(''week'',0,1,''2026-12-15T12:00Z'')',
   'select private.maker_recognition(''9000000000060001'',0,''2026-12-15T12:00Z'',null)']loop
   started:=clock_timestamp();execute query;
   return next diag('sample '||sample||' elapsed_ms='||round(extract(epoch from clock_timestamp()-started)*1000,2)||' '||query);
  end loop;
 end loop;
end;$$;
select *from pg_temp.measure();
select *from finish();
rollback;
