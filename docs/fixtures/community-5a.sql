-- Pre-migration design proof only. All fixtures and objects roll back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(20);
create temporary table proof_accounts(id text primary key, active boolean not null);
create temporary table proof_projects(id text primary key, maker text references proof_accounts, visible boolean not null, published_at timestamptz not null);
create temporary table proof_votes(project text references proof_projects, voter text references proof_accounts, cast_at timestamptz not null, removed_at timestamptz, valid boolean not null default true, check(removed_at is null or removed_at >= cast_at));
insert into proof_accounts values ('maker',true),('a',true),('b',true),('c',true),('d',true),('e',true),('f',true),('g',false),('h',true),('j',true);
insert into proof_projects values ('p','maker',true,'2026-12-29 00:00Z'),('q','maker',true,'2026-12-29 00:00Z'),('r','maker',true,'2026-12-31 18:30Z');
insert into proof_votes values
 ('p','a','2026-12-30 00:00Z',null,true),
 ('p','b','2026-12-30 00:00Z','2026-12-31 18:30Z',true),
 ('p','c','2026-12-30 00:00Z','2026-12-31 18:29:59.999999Z',true),
 ('p','d','2026-12-31 18:30Z',null,true),
 ('p','e','2026-12-30 00:00Z','2027-01-01 00:00Z',true),
 ('p','f','2026-12-30 00:00Z','2027-01-01 00:00Z',true),
 ('p','f','2027-01-01 00:00Z',null,true),
 ('p','g','2026-12-30 00:00Z',null,true),
 ('p','h','2026-12-30 00:00Z',null,false),
 ('p','maker','2026-12-30 00:00Z',null,true),
 ('q','a','2026-12-30 00:00Z',null,true),
 ('q','j','2026-12-30 00:00Z',null,true);
create temporary view proof_closed as
 select distinct v.project,v.voter from proof_votes v
 join proof_projects p on p.id=v.project
 join proof_accounts a on a.id=v.voter
 join proof_accounts m on m.id=p.maker
 where v.cast_at < timestamptz '2026-12-31 18:30Z'
 and (v.removed_at is null or v.removed_at >= timestamptz '2026-12-31 18:30Z')
 and a.active and m.active and p.visible and v.valid and v.voter<>p.maker;
select is((select array_agg(voter order by voter) from proof_closed where project='p'),array['a','b','e','f'],'closed cutoff has exactly the four golden supporters');
select ok(exists(select 1 from proof_closed where voter='b'),'removal exactly at cutoff counts');
select ok(not exists(select 1 from proof_closed where voter='c'),'removal before cutoff does not count');
select ok(not exists(select 1 from proof_closed where voter='d'),'cast exactly at cutoff does not count');
select is((select count(*) from proof_closed where voter='f'),1::bigint,'later recast does not duplicate or erase closed support');
select is((select count(distinct v.voter) from proof_votes v join proof_accounts a on a.id=v.voter where project='p' and removed_at is null and valid and a.active and voter<>'maker'),3::bigint,'live state differs from the closed cutoff: a,d,f');
select ok(not exists(select 1 from proof_closed where voter='maker'),'maker earns no self support');
select ok(not exists(select 1 from proof_closed where voter='g'),'current inactive voter earns no support');
select ok(not exists(select 1 from proof_closed where voter='h'),'invalidated vote earns no support');
select is((select count(distinct voter) from proof_closed),5::bigint,'maker supporter union across two projects deduplicates a');
select is((select array_agg(id order by id) from proof_projects where published_at >= timestamptz '2025-12-31 18:30Z' and published_at < timestamptz '2026-12-31 18:30Z'),array['p','q'],'exclusive publication end excludes r from the 2026 board');
select is(date_trunc('week',timestamptz '2026-12-31 18:29Z' at time zone 'Asia/Kolkata'),date_trunc('week',timestamptz '2026-12-31 18:30Z' at time zone 'Asia/Kolkata'),'IST year boundary shares one Monday week');
select isnt(date_trunc('month',timestamptz '2026-12-31 18:29Z' at time zone 'Asia/Kolkata'),date_trunc('month',timestamptz '2026-12-31 18:30Z' at time zone 'Asia/Kolkata'),'IST boundary changes calendar month');
select isnt(date_trunc('year',timestamptz '2026-12-31 18:29Z' at time zone 'Asia/Kolkata'),date_trunc('year',timestamptz '2026-12-31 18:30Z' at time zone 'Asia/Kolkata'),'IST boundary changes calendar year');
update proof_accounts set active=false where id='a';
select is((select count(*) from proof_closed where project='p'),3::bigint,'current suspension corrects closed counts');
update proof_accounts set active=true where id='a';
select is((select count(*) from proof_closed where project='p'),4::bigint,'restoration reevaluates preserved intervals');
update proof_projects set visible=false where id='p';
select is((select count(*) from proof_closed where project='p'),0::bigint,'hidden project disappears from historical results');
update proof_projects set visible=true where id='p';
update proof_accounts set active=false where id='maker';
select is((select count(*) from proof_closed),0::bigint,'inactive maker excludes every project');
update proof_accounts set active=true where id='maker';
select is((select count(*) from (select project,voter from proof_votes where removed_at is null group by project,voter having count(*)>1) duplicates),0::bigint,'fixture has one open interval per pair');
select is((select count(*) from proof_votes x join proof_votes y on x.project=y.project and x.voter=y.voter and x.ctid<y.ctid where tstzrange(x.cast_at,x.removed_at,'[)') && tstzrange(y.cast_at,y.removed_at,'[)')),0::bigint,'fixture has no overlapping intervals, including adjacent recast');
select * from finish();
rollback;
