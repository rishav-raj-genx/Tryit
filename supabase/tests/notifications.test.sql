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
select ok((select relrowsecurity from pg_class where oid='private.notifications'::regclass),'notice RLS enabled');
select ok(not has_table_privilege('authenticated','private.notifications','SELECT,INSERT,UPDATE,DELETE'),'private notice storage denied');
select ok(not has_function_privilege('authenticated','private.deliver_comment_notices(uuid)','EXECUTE'),'delivery helper denied');
select is((select array_agg(column_name::text order by ordinal_position) from information_schema.columns where table_schema='private' and table_name='notifications'),array['id','event_id','recipient_id','reasons','created_at','read_at'],'storage contains pointers and read state only');
select pg_temp.actor(2);
set local role authenticated;
select pg_temp.mutate('create',1,1,0,'Useful @fixture-maker-a @fixture-maker-a');
reset role;
select is((select count(*) from private.notifications),1::bigint,'maker and repeated mention merge');
select is((select reasons from private.notifications),array['feedback','mention'],'all matching reasons recorded');
select pg_temp.actor(1);
set local role authenticated;
select is((public.get_inbox_unread()->>'unread')::int,1,'recipient sees unread');
select is(jsonb_array_length(public.list_inbox('{"cursor":null}')->'items'),1,'recipient sees one pointer notice');
select ok(not ((public.list_inbox('{"cursor":null}')->'items'->0) ?| array['body','recipientId','eventId','actorId']),'inbox excludes comment text and private identities');
select throws_ok($q$select public.list_inbox('{"cursor":null,"recipientId":"00000000-0000-4000-8000-000000000002"}')$q$,'22023','Invalid inbox page.','recipient selection cannot be forged');
reset role;
create temporary table notices as select id,read_at from private.notifications;
grant select on notices to authenticated;
select pg_temp.actor(3);
set local role authenticated;
select is((public.get_inbox_unread()->>'unread')::int,0,'another account cannot read recipient inbox');
select throws_ok($q$select public.mark_notice_read((select id from notices))$q$,'42501','This notice is unavailable.','direct cross-account mark denied');
select pg_temp.mutate('create',2,2,0,'Answer @fixture-maker-a @fixture-maker-b',1);
reset role;
select is((select count(*) from private.notifications),3::bigint,'reply delivers once to maker and root author');
select is((select count(*) from private.notifications where reasons=array['mention','reply']),2::bigint,'reply reasons deduplicated for both recipients');
select pg_temp.actor(3);
set local role authenticated;
select pg_temp.mutate('create',2,2,0,'Answer @fixture-maker-a @fixture-maker-b',1);
reset role;
select is((select count(*) from private.notifications),3::bigint,'accepted retry creates no notices');
select pg_temp.actor(1);
set local role authenticated;
select ok(public.mark_notice_read((select id from notices)),'recipient marks read');
reset role;
update notices set read_at=(select read_at from private.notifications where id=notices.id);
set local role authenticated;
select ok(public.mark_notice_read((select id from notices)),'mark read retry accepted');
reset role;
select is((select n.read_at from private.notifications n join notices t using(id)),(select read_at from notices),'retry preserves first read timestamp');
select pg_temp.actor(2);
set local role authenticated;
select pg_temp.mutate('edit',1,3,0,'Changed @fixture-maker-a');
reset role;
select is((select count(*) from private.notifications),3::bigint,'unchanged mention and edit do not ping maker again');
select pg_temp.actor(1);
set local role authenticated;
select pg_temp.mutate('create',3,4,0,'Self @fixture-maker-a raw fixture-peer-d mail@fixture-peer-d.com https://example.com/#@fixture-peer-d @unknown-person');
reset role;
select is((select count(*) from private.notifications),3::bigint,'self and raw names URLs emails unknown names create no notices');
select pg_temp.actor(2);
set local role authenticated;
select pg_temp.mutate('edit',1,5,1,'New @fixture-peer-d');
reset role;
select is((select count(*) from private.notifications),4::bigint,'new mention on edit delivers once');
select pg_temp.actor(4);
set local role authenticated;
select is((public.get_inbox_unread()->>'unread')::int,1,'new mention recipient can read');
reset role;
update private.comments set visibility='hidden' where id='60000000-0000-4000-8000-000000000001';
set local role authenticated;
select is((public.get_inbox_unread()->>'unread')::int,0,'hidden comment suppresses unread');
select is(jsonb_array_length(public.list_inbox('{"cursor":null}')->'items'),0,'hidden comment suppresses inbox');
select is(public.get_comment_thread('30000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002'),null::jsonb,'hidden root suppresses direct reply thread');
reset role;
select pg_temp.actor(1);
set local role authenticated;
select throws_ok($q$select public.mark_notice_read((select id from notices))$q$,'42501','This notice is unavailable.','hidden notice cannot be marked read');
reset role;
update private.comments set visibility='visible' where id='60000000-0000-4000-8000-000000000001';
select pg_temp.actor(2);
set local role authenticated;
select is(public.get_comment_thread('30000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000002'),null::jsonb,'direct thread cannot cross projects');
select is(jsonb_array_length(public.get_comment_thread('30000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002')->'roots'),1,'direct reply returns its visible root');
reset role;
create function pg_temp.reject_notice() returns trigger language plpgsql as $$begin raise exception 'Synthetic delivery failure';end$$;
create trigger synthetic_notice_failure before insert on private.notifications for each row execute function pg_temp.reject_notice();
select pg_temp.actor(2);
set local role authenticated;
select throws_ok($q$select pg_temp.mutate('create',4,6)$q$,'P0001','Synthetic delivery failure','delivery failure rolls comment transaction back');
reset role;
drop trigger synthetic_notice_failure on private.notifications;
select is((select count(*) from private.comments where id='60000000-0000-4000-8000-000000000004'),0::bigint,'no comment survives delivery failure');
select is((select count(*) from private.comment_events where comment_id='60000000-0000-4000-8000-000000000004'),0::bigint,'no event survives delivery failure');
select is((select count(*) from private.comment_requests where request_id='70000000-0000-4000-8000-000000000006'),0::bigint,'no retry receipt survives delivery failure');
select pg_temp.actor(2);
set local role authenticated;
select pg_temp.mutate('create',4,6);
reset role;
select is((select count(*) from private.notifications),5::bigint,'same request recovers after delivery failure');
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000002';
select pg_temp.actor(1);
set local role authenticated;
select is((public.get_inbox_unread()->>'unread')::int,0,'suspended author and hidden-parent reply reasons suppressed');
reset role;
update private.accounts set status='active' where auth_user_id='00000000-0000-4000-8000-000000000002';
update private.projects set title='Current project title' where id='30000000-0000-4000-8000-000000000001';
select pg_temp.actor(1);
set local role authenticated;
select is(public.list_inbox('{"cursor":null}')->'items'->0->>'projectTitle','Current project title','notice title resolved at read');
reset role;
select ok(not has_function_privilege('anon','public.list_inbox(jsonb)','EXECUTE'),'guest inbox RPC denied');
select ok(not has_function_privilege('anon','public.get_inbox_unread()','EXECUTE'),'guest count RPC denied');
select ok(not has_function_privilege('anon','public.mark_notice_read(uuid)','EXECUTE'),'guest mark-read RPC denied');
select pg_temp.actor(4);
set local role authenticated;
select is((public.list_inbox('{"cursor":null}')->'items'->0->'actor'->>'githubUsername'),'fixture-maker-b','notice uses trusted current author username');
reset role;
update auth.identities set identity_data=jsonb_set(identity_data,'{user_name}','"fixture-renamed"') where user_id='00000000-0000-4000-8000-000000000002';
select pg_temp.actor(2);
select public.activate_github_account();
select pg_temp.actor(4);
set local role authenticated;
select is((public.list_inbox('{"cursor":null}')->'items'->0->'actor'->>'githubUsername'),'fixture-renamed','notice reads current renamed identity without saved snapshots');
reset role;
select pg_temp.actor(2);
do $$begin for n in 100..124 loop
 update private.comment_requests set created_at=clock_timestamp()-interval '2 hours';
 perform pg_temp.mutate('create',n,n);
end loop;end$$;
select pg_temp.actor(1);
create temporary table inbox_page as select public.list_inbox('{"cursor":null}') value;
grant select on inbox_page to authenticated;
set local role authenticated;
select is(jsonb_array_length((select value->'items' from inbox_page)),20,'inbox page bounded to twenty');
select ok((select value->'nextCursor' from inbox_page)<>'null'::jsonb,'older cursor provided');
select ok(not exists(select 1 from jsonb_array_elements((select value->'items' from inbox_page)) a join jsonb_array_elements(public.list_inbox(jsonb_build_object('cursor',(select value->'nextCursor' from inbox_page)))->'items') b on a->>'noticeId'=b->>'noticeId'),'older page has no duplicate pointers');
reset role;
update private.accounts set status='suspended' where auth_user_id='00000000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($q$select public.get_inbox_unread()$q$,'42501','This action is unavailable for this account.','suspended recipient cannot read count');
select throws_ok($q$select public.list_inbox('{"cursor":null}')$q$,'42501','This action is unavailable for this account.','suspended recipient cannot read inbox');
reset role;
update private.accounts set status='active' where auth_user_id='00000000-0000-4000-8000-000000000001';
select pg_temp.actor(2);
select public.close_own_account('CLOSE');
select is((select count(*) from private.notifications n join private.comment_events e on e.id=n.event_id where e.actor_id='00000000-0000-4000-8000-000000000002' or n.recipient_id='00000000-0000-4000-8000-000000000002'),0::bigint,'account closure clears sent and received pointers');
select pg_temp.actor(1);
select is(jsonb_array_length(public.list_inbox('{"cursor":null}')->'items'),0,'closed author and removed parent suppress remaining reply notice');
update private.projects set state='deleted' where id='30000000-0000-4000-8000-000000000001';
select is((select count(*) from private.notifications),0::bigint,'project removal cleans pointers before deleting events');
select * from finish();
rollback;
