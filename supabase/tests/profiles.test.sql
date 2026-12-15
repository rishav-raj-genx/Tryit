begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
grant usage on schema extensions to anon, authenticated;
grant execute on all functions in schema extensions to anon, authenticated;
select plan(49);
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
select is((select name_revision from private.accounts where github_id='900000000000001'),0,'activation creates revision without visiting settings');
select is(private.require_active_member(),'00000000-0000-4000-8000-000000000001'::uuid,'participation requires no settings visit');
select ok(not has_function_privilege('anon','public.get_own_profile()','EXECUTE'),'guest cannot read owner editor data');
select ok(not has_function_privilege('anon','public.update_display_name(jsonb)','EXECUTE'),'guest cannot mutate a name');
set local role authenticated;
select is(public.get_own_profile()->>'revision','0','owner receives current revision');
select is(public.update_display_name('{"displayName":"  Updated fixture  ","expectedRevision":0}')#>>'{profile,displayName}','Updated fixture','owner name trimmed and saved');
select is(public.get_own_profile()->>'revision','1','successful change advances private revision');
select is(public.update_display_name('{"displayName":"Updated fixture","expectedRevision":1}')->>'revision','1','no-op preserves revision');
select throws_ok($$select public.update_display_name('{"displayName":"Stale fixture","expectedRevision":0}')$$,'40001',null,'stale save cannot overwrite newer value');
select throws_ok($$select public.update_display_name('{"displayName":"","expectedRevision":1}')$$,'22023',null,'blank denied');
select throws_ok($$select public.update_display_name('{"displayName":" \t\n ","expectedRevision":1}')$$,'22023',null,'whitespace-only denied');
select throws_ok(format('select public.update_display_name(%L::jsonb)',jsonb_build_object('displayName',U&'\00A0\2003\FEFF','expectedRevision',1)::text),'22023',null,'Unicode whitespace-only denied');
select throws_ok(format('select public.update_display_name(%L::jsonb)',jsonb_build_object('displayName',repeat('a',81),'expectedRevision',1)::text),'22023',null,'81 characters denied');
select throws_ok(format('select public.update_display_name(%L::jsonb)',jsonb_build_object('displayName','bad'||chr(1),'expectedRevision',1)::text),'22023',null,'control characters denied');
select throws_ok(format('select public.update_display_name(%L::jsonb)',jsonb_build_object('displayName','bad'||U&'\0085','expectedRevision',1)::text),'22023',null,'Unicode control characters denied');
select throws_ok($$select public.update_display_name('{"displayName":"Fixture","expectedRevision":-1}')$$,'22023',null,'negative revision denied');
select throws_ok($$select public.update_display_name('{"displayName":"Fixture","expectedRevision":1.5}')$$,'22023',null,'fractional revision denied');
select throws_ok($$select public.update_display_name('{"displayName":"Fixture","expectedRevision":"1"}')$$,'22023',null,'string revision denied');
select throws_ok($$select public.update_display_name('{"displayName":null,"expectedRevision":1}')$$,'22023',null,'null name denied');
select throws_ok($$select public.update_display_name('[]')$$,'22023',null,'non-object mutation denied');
select throws_ok($$select public.update_display_name('{"displayName":"Fixture"}')$$,'22023',null,'missing revision denied');
select throws_ok(format('select public.update_display_name(%L::jsonb)',
 (jsonb_build_object('displayName','Forbidden fixture','expectedRevision',1)||jsonb_build_object(field,null))::text),'22023',null,'unknown field rejected: '||field)
 from unnest(array['email','phone','age','dateOfBirth','role','githubId','githubUsername','activatedAt','bio','handle']) field;
select is(public.update_display_name('{"displayName":"x","expectedRevision":1}')#>>'{profile,displayName}','x','one character accepted');
select is(char_length(public.update_display_name(jsonb_build_object('displayName',repeat('a',80),'expectedRevision',2))#>>'{profile,displayName}'),80,'80 characters accepted');
select is(char_length(public.update_display_name(jsonb_build_object('displayName',repeat(U&'\+01F680',80),'expectedRevision',3))#>>'{profile,displayName}'),80,'80 astral Unicode code points accepted');
select is(public.update_display_name(jsonb_build_object('displayName',U&'e\0301\00A0\2003name','expectedRevision',4))#>>'{profile,displayName}',U&'\00E9 name','NFC and Unicode whitespace normalized');
select is(public.update_display_name('{"displayName":"<img src=x onerror=alert(1)>","expectedRevision":5}')#>>'{profile,displayName}','<img src=x onerror=alert(1)>','HTML-like name stored as plain text');
select is(public.get_own_profile()#>>'{profile,githubId}','900000000000001','name edits preserve stable GitHub ID');
select is(public.get_own_profile()#>>'{profile,githubUsername}','fixture-maker-a','name edits preserve trusted GitHub username');
reset role;
select is((select raw_user_meta_data from auth.users where id='00000000-0000-4000-8000-000000000001'),'{"fixture":"unchanged"}'::jsonb,'editing never changes Auth metadata');
select is((select identity_data from auth.identities where user_id='00000000-0000-4000-8000-000000000001')->>'full_name','Shared fixture name','editing never changes provider identity');
select is((select role from private.accounts where github_id='900000000000001'),'member','editing never changes role');
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');perform public.activate_github_account();end$$;
set local role authenticated;
select throws_ok($$select public.update_display_name('{"displayName":"Hijack fixture","expectedRevision":0,"githubId":"900000000000001"}')$$,'22023',null,'peer cannot target another GitHub ID');
select is(public.update_display_name('{"displayName":"<img src=x onerror=alert(1)>","expectedRevision":0}')#>>'{profile,githubId}','900000000000002','peer changes only own account, same name allowed');
select throws_ok($$update public.profiles set display_name='Hijack fixture' where github_id='900000000000001'$$,'42501',null,'direct peer table update denied');
reset role;
set local role anon;
select is((select count(*)::int from public.profiles where display_name='<img src=x onerror=alert(1)>'),2,'guest sees separate same-name profiles');
reset role;
select is((select array_agg(column_name::text order by ordinal_position) from information_schema.columns where table_schema='public' and table_name='profiles'),array['github_id','github_username','display_name'],'public projection still has exact three fields, no private revision');
update private.accounts set status='suspended' where github_id='900000000000002';
select throws_ok($$select public.update_display_name('{"displayName":"Blocked fixture","expectedRevision":1}')$$,'42501',null,'suspended save denied');
select throws_ok('select public.get_own_profile()','42501',null,'suspended owner editor data denied');
update private.accounts set status='active' where github_id='900000000000002';
delete from auth.sessions where user_id='00000000-0000-4000-8000-000000000002';
select throws_ok($$select public.update_display_name('{"displayName":"Blocked fixture","expectedRevision":1}')$$,'42501',null,'revoked session save denied');
select * from finish();
rollback;
