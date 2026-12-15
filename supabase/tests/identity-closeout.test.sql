begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
grant usage on schema extensions to anon, authenticated;
grant execute on all functions in schema extensions to anon, authenticated;
select plan(15);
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
do $$begin perform pg_temp.session_for('00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');end$$;
update auth.identities set identity_data=identity_data || jsonb_build_object('full_name',chr(1)) where user_id='00000000-0000-4000-8000-000000000001';
do $$begin perform public.activate_github_account();end$$;
select ok((select display_name='fixture-maker-a' from public.profiles where github_id='900000000000001'),'invalid provider default name falls back to trusted login');
update auth.users set banned_until=now()+interval '1 hour' where id='00000000-0000-4000-8000-000000000001';
set local role anon;
select is((select count(*)::int from public.profiles),0,'Auth-blocked member has no public profile projection');
reset role;
update auth.users set banned_until=null,deleted_at=now() where id='00000000-0000-4000-8000-000000000001';
set local role anon;
select is((select count(*)::int from public.profiles),0,'Auth-soft-deleted member has no public profile projection');
reset role;
update auth.users set deleted_at=null where id='00000000-0000-4000-8000-000000000001';
update auth.identities set identity_data=identity_data || '{"user_name":"fixture-maker-a"}' where user_id='00000000-0000-4000-8000-000000000002';
set local role anon;
select is((select count(*)::int from public.profiles),0,'known current-login collision exposes no eligible mention/profile recipient');
reset role;
select throws_ok('select public.activate_github_account()', '42501', null, 'ambiguous trusted login rejects activation');
select throws_ok('select private.require_active_member()', '42501', null, 'ambiguous current login cannot participate');
select lives_ok('select public.get_account_privacy()', 'identity conflict retains private privacy path');
update auth.identities set identity_data=identity_data || '{"user_name":"fixture-maker-b"}' where user_id='00000000-0000-4000-8000-000000000002';
select lives_ok('select private.require_active_member()', 'trusted conflict resolution restores eligibility');
select is(private.default_display_name(U&'\00A0\FEFF','fixture-login'),'fixture-login','Unicode blank default falls back');
select is(private.default_display_name(U&' e\0301  name ','fixture-login'),U&'\00E9 name','default normalizes NFC and whitespace');
select is(char_length(private.default_display_name(repeat(U&'\+01F600',81),'fixture-login')),80,'default bounds Unicode code points');
select is(private.default_display_name(null,'fixture-login'),'fixture-login','missing provider name falls back');
select is(private.default_display_name('<script>name</script>','fixture-login'),'<script>name</script>','default remains plain text for escaped rendering');
select ok((select bool_and(private.github_access_token(jsonb_build_object(
  'user_id','00000000-0000-4000-8000-000000000001','authentication_method',method,
  'claims',jsonb_build_object('amr','[{"method":"oauth"}]'::jsonb)))#>>'{error,http_code}'='403')
  from unnest(array['password','otp','totp','recovery','invite','sso/saml','anonymous','web3','passkey','oauth_provider/authorization_code']) as methods(method)),
  'token hook rejects every alternate authentication method even with forged OAuth AMR');
select ok((select bool_and(private.before_user_created(jsonb_build_object('user',jsonb_build_object(
  'app_metadata',jsonb_build_object('provider',provider,'providers',jsonb_build_array(provider)))))#>>'{error,http_code}'='403')
  from unnest(array['email','phone','google','anonymous','saml','web3']) as providers(provider)),
  'creation hook denies alternate identity providers');
select * from finish();
rollback;
