begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
grant usage on schema extensions to anon, authenticated;
grant execute on all functions in schema extensions to anon, authenticated;
select plan(50);
create function pg_temp.session_for(subject uuid, session_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', subject, 'role', 'authenticated',
    'exp', extract(epoch from now())::bigint + 3600, 'session_id', session_id,
    'amr', '[{"method":"oauth"}]'::jsonb, 'app_metadata', '{"provider":"github","providers":["github"]}'::jsonb)::text, true);
end;
$$;
insert into auth.users(id,raw_app_meta_data,raw_user_meta_data) values
 ('00000000-0000-4000-8000-000000000001','{"provider":"github","providers":["github"]}','{"fixture":"unchanged"}'),
 ('00000000-0000-4000-8000-000000000002','{"provider":"github","providers":["github"]}','{}');
insert into auth.identities(id,user_id,provider,provider_id,identity_data) values
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','github','900000000000001','{"sub":"900000000000001","user_name":"fixture-maker-a","full_name":"Shared fixture name"}'),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002','github','900000000000002','{"sub":"900000000000002","user_name":"fixture-maker-b","full_name":"Shared fixture name"}');
insert into auth.sessions(id,user_id,aal) values
 ('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','aal1'),
 ('20000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002','aal1');
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001'); perform public.activate_github_account();end$$;
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');perform public.activate_github_account();perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');end$$;
select ok(not has_function_privilege('authenticated','private.operator_change_account(uuid,text,text,text)','EXECUTE'),'client cannot invoke operator role/status changes');
select ok(not has_function_privilege('anon','public.close_own_account(text)','EXECUTE'),'guest closure denied');
select ok(not has_table_privilege('authenticated','private.account_closures','SELECT'),'closure markers private');
select ok(not has_table_privilege('authenticated','private.account_requests','SELECT'),'account requests private');
select ok(not has_table_privilege('authenticated','private.account_operator_events','INSERT'),'operator audit cannot be forged by client');
select throws_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000000001','role','admin',' ')$$,'22023',null,'operator reason required');
select throws_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000009999','role','admin','Synthetic verification')$$,'42501',null,'operator cannot create unknown target');
select lives_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000000001','role','admin','Synthetic exact-ID bootstrap')$$,'trusted operator promotes exact existing ID');
select lives_ok('select private.require_active_member(true)','same GitHub session now has current admin role');
select is((select role from private.accounts where auth_user_id='00000000-0000-4000-8000-000000000002'),'member','same-name peer receives no role');
select lives_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000000001','role','member','Synthetic revoke')$$,'operator revokes role');
select throws_ok('select private.require_active_member(true)','42501',null,'stale admin JWT denied immediately');
select is((select count(*)::int from private.account_operator_events),2,'operator changes recorded');
select lives_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000000001','status','suspended','Synthetic suspension')$$,'operator suspension succeeds');
select throws_ok('select private.require_active_member()','42501',null,'suspended participation denied');
set local role authenticated;
select is(public.get_account_privacy()->>'status','suspended','suspended member retains own privacy');
select throws_ok($$select public.update_display_name('{"displayName":"Blocked","expectedRevision":0}')$$,'42501',null,'suspended settings cannot mutate public name');
select is(public.submit_account_request('{"requestId":"30000000-0000-4000-8000-000000000001","category":"account_review","note":"Synthetic restriction review"}')->>'state','open','restricted review request recorded');
select is(public.submit_account_request('{"requestId":"30000000-0000-4000-8000-000000000001","category":"account_review","note":"Synthetic restriction review"}')->>'state','open','request retry idempotent');
select throws_ok($$select public.submit_account_request('{"requestId":"30000000-0000-4000-8000-000000000002","category":"privacy","note":"Fixture","role":"admin"}')$$,'22023',null,'request cannot submit role or state');
select is(jsonb_array_length(public.get_account_requests()),1,'owner sees own request only');
reset role;
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');end$$;
select is(jsonb_array_length(public.get_account_requests()),0,'same-name peer cannot read another account request');
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');end$$;
select lives_ok($$select private.operator_review_account_request('30000000-0000-4000-8000-000000000001')$$,'operator can review private request');
select is(public.get_account_requests()->0->>'state','reviewed','owner sees actual review state');
do $$begin for n in 2..5 loop perform public.submit_account_request(jsonb_build_object('requestId','30000000-0000-4000-8000-'||lpad(n::text,12,'0'),'category','privacy','note','Synthetic request '||n));end loop;end$$;
select throws_ok($$select public.submit_account_request('{"requestId":"30000000-0000-4000-8000-000000000006","category":"privacy","note":"Synthetic limit"}')$$,'54000',null,'account request rate limit enforced per actor');
select throws_ok($$select private.operator_change_account('fixture-maker-a','role','admin','Invalid name target')$$,'22P02',null,'operator cannot use a GitHub login in place of an internal UUID');
select lives_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000000001','status','active','Synthetic verified-ID recovery')$$,'operator restores same verified existing identity');
select is((select role from private.accounts where auth_user_id='00000000-0000-4000-8000-000000000001'),'member','recovery never auto-restores admin');
select lives_ok('select private.require_active_member()','same session can participate after authorized recovery');
select throws_ok($$select public.close_own_account('wrong')$$,'22023',null,'closure requires explicit confirmation');
insert into auth.sessions(id,user_id,aal) values('20000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','aal1');
insert into auth.refresh_tokens(token,user_id,revoked,session_id) values('synthetic-only-refresh-token','00000000-0000-4000-8000-000000000001',false,'20000000-0000-4000-8000-000000000001');
select is(public.revoke_own_sessions(),true,'global revocation succeeds');
select is((select count(*)::int from auth.sessions where user_id='00000000-0000-4000-8000-000000000001'),0,'all owner sessions removed');
select is((select count(*)::int from auth.refresh_tokens where user_id='00000000-0000-4000-8000-000000000001'),0,'owner refresh tokens removed');
select is((select count(*)::int from auth.sessions where user_id='00000000-0000-4000-8000-000000000002'),1,'peer session unaffected');
select throws_ok('select public.get_account_privacy()','42501',null,'revoked JWT cannot read private data');
select throws_ok($$select public.close_own_account('CLOSE')$$,'42501',null,'revoked JWT cannot close account');
insert into auth.sessions(id,user_id,aal) values('20000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','aal1');
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000004');end$$;
select lives_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000000001','status','suspended','Synthetic pre-closure restriction')$$,'restricted closure fixture');
set local role authenticated;
select is(public.close_own_account('CLOSE'),'{"closed":true}'::jsonb,'suspended owner may close own account');
reset role;
select is((select count(*)::int from auth.users where id='00000000-0000-4000-8000-000000000001'),0,'Auth user removed');
select is((select count(*)::int from auth.identities where user_id='00000000-0000-4000-8000-000000000001'),0,'provider identity removed');
select is((select count(*)::int from private.accounts where auth_user_id='00000000-0000-4000-8000-000000000001'),0,'private mapping removed');
select is((select count(*)::int from private.account_requests where auth_user_id='00000000-0000-4000-8000-000000000001'),0,'account requests removed on closure');
select is((select count(*)::int from public.profiles where github_id='900000000000001'),0,'public name and identity projection removed');
select is((select count(*)::int from public.profiles where github_id='900000000000002'),1,'same-name peer remains');
select is((select octet_length(github_hash) from private.account_closures),32,'minimal private closure hash retained');
select throws_ok($$select private.operator_change_account('00000000-0000-4000-8000-000000000001','status','active','Unsafe closed recovery')$$,'42501',null,'operator cannot resurrect deleted account');
insert into auth.users(id,raw_app_meta_data) values('00000000-0000-4000-8000-000000000003','{"provider":"github","providers":["github"]}');
insert into auth.identities(id,user_id,provider,provider_id,identity_data) values('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000003','github','900000000000001','{"sub":"900000000000001","user_name":"fixture-renamed"}');
insert into auth.sessions(id,user_id,aal) values('20000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000003','aal1');
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000005');end$$;
select throws_ok('select public.activate_github_account()','42501',null,'replayed/new login cannot recreate closed GitHub account');
select is(private.github_access_token('{"user_id":"00000000-0000-4000-8000-000000000003","authentication_method":"oauth","claims":{"amr":[{"method":"oauth"}]}}')#>>'{error,http_code}','403','token hook rejects closed GitHub identity');
select throws_ok('select private.require_active_member()','42501',null,'recreated Auth session cannot participate');
select is((select array_agg((table_schema::text||'.'||table_name::text) order by (table_schema::text||'.'||table_name::text) collate "C") from information_schema.tables where table_schema in ('private','public') and table_type='BASE TABLE'),array['private.account_closures','private.account_operator_events','private.account_requests','private.accounts','private.action_notices','private.action_reviews','private.comment_event_mentions','private.comment_events','private.comment_mentions','private.comment_requests','private.comments','private.image_cleanup','private.moderation_events','private.moderation_restrictions','private.notifications','private.operating_controls','private.operating_events','private.project_images','private.project_requests','private.projects','private.report_cases','private.report_receipts','private.repository_accounts','private.repository_aliases','private.repository_budget','private.repository_cache','private.repository_jobs','private.repository_tickets','private.retention_holds','private.safety_budget','private.try_clicks','private.vote_intervals','private.vote_pairs','private.vote_requests','public.profiles'],'new domain tables require an explicit closure cleanup decision');
select * from finish();
rollback;
