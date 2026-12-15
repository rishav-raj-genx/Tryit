-- Recovery: forward-fix only; never remove closure markers or restore a closed identity automatically.
begin;
create table private.account_closures (
  github_hash bytea primary key,
  closed_at timestamptz not null default now()
);
create table private.account_requests (
  id uuid primary key,
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in ('privacy', 'account_review', 'urgent_safety')),
  note text not null check (char_length(btrim(note)) between 1 and 1000),
  state text not null default 'open' check (state in ('open', 'reviewed')),
  created_at timestamptz not null default now()
);
create table private.account_operator_events (
  id bigint generated always as identity primary key,
  target_hash bytea not null,
  operator text not null,
  field text not null,
  previous_value text not null,
  new_value text not null,
  reason text not null,
  created_at timestamptz not null default now()
);
alter table private.account_closures enable row level security;
alter table private.account_requests enable row level security;
alter table private.account_operator_events enable row level security;
revoke all on private.account_closures, private.account_requests, private.account_operator_events from public, anon, authenticated, service_role;
create function private.identity_hash(value text) returns bytea language sql immutable set search_path='' as $$
  select sha256(convert_to('tryit:github:' || value, 'UTF8'));
$$;

create or replace function private.require_active_member(admin_required boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare identity_row record; account_row private.accounts%rowtype;
begin
  select * into identity_row from private.github_identity();
  select * into account_row from private.accounts where auth_user_id=identity_row.user_id for share;
  if not found or account_row.github_id<>identity_row.provider_id or account_row.status<>'active'
    or (admin_required and account_row.role<>'admin')
    or exists(select 1 from private.account_closures where github_hash=private.identity_hash(identity_row.provider_id)) then
    raise exception using errcode='42501',message='This action is unavailable for this account.';
  end if;
  return account_row.auth_user_id;
end;
$$;
create or replace function private.profile_visible(target text, username text) returns boolean
language sql stable security definer set search_path='' as $$
  select not exists(select 1 from private.account_closures where github_hash=private.identity_hash(target))
    and exists(select 1 from private.accounts a join auth.identities i on i.user_id=a.auth_user_id
      where a.github_id=target and a.status='active' and i.provider='github' and i.provider_id=target
        and i.identity_data->>'sub'=target and i.identity_data->>'user_name'=username
        and (select count(*) from auth.identities all_identities where all_identities.user_id=a.auth_user_id)=1);
$$;

alter function public.activate_github_account() set schema private;
alter function private.activate_github_account() rename to activate_github_account_base;
revoke execute on function private.activate_github_account_base() from public, anon, authenticated, service_role;
create function public.activate_github_account() returns jsonb language plpgsql security definer set search_path='' as $$
declare identity_row record; result jsonb;
begin
  perform 1 from auth.users where id=auth.uid() for update;
  select * into identity_row from private.github_identity();
  perform pg_advisory_xact_lock(hashtextextended('tryit:github:' || identity_row.provider_id,0));
  if exists(select 1 from private.account_closures where github_hash=private.identity_hash(identity_row.provider_id)) then
    raise exception using errcode='42501',message='This account is closed and cannot reactivate.';
  end if;
  result:=private.activate_github_account_base();
  if result->>'status'<>'active' then result:=result || jsonb_build_object('githubId',identity_row.provider_id);end if;
  return result;
end;
$$;
grant execute on function public.activate_github_account() to authenticated;

alter function private.github_access_token(jsonb) rename to github_access_token_base;
revoke execute on function private.github_access_token_base(jsonb) from supabase_auth_admin;
create function private.github_access_token(event jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from auth.identities i join private.account_closures c on c.github_hash=private.identity_hash(i.provider_id)
    where i.user_id=(event->>'user_id')::uuid and i.provider='github') then
    return '{"error":{"http_code":403,"message":"This account is closed."}}'::jsonb;
  end if;
  return private.github_access_token_base(event);
end;
$$;
grant execute on function private.github_access_token(jsonb) to supabase_auth_admin;

create function public.get_account_privacy() returns jsonb language plpgsql security definer set search_path='' as $$
declare identity_row record; result jsonb;
begin
  select * into identity_row from private.github_identity();
  select jsonb_build_object('status',a.status,'role',a.role,'activatedAt',a.activated_at,
    'githubId',identity_row.provider_id,'githubUsername',identity_row.username,'displayName',p.display_name) into result
  from private.accounts a left join public.profiles p on p.github_id=a.github_id
  where a.auth_user_id=identity_row.user_id and a.github_id=identity_row.provider_id;
  return coalesce(result,jsonb_build_object('status','pending','role','member','activatedAt',null,
    'githubId',identity_row.provider_id,'githubUsername',identity_row.username,'displayName',null));
end;
$$;
grant execute on function public.get_account_privacy() to authenticated;

create function public.revoke_own_sessions() returns boolean language plpgsql security definer set search_path='' as $$
declare identity_row record;
begin
  perform 1 from auth.users where id=auth.uid() for update;
  select * into identity_row from private.github_identity();
  delete from auth.refresh_tokens where user_id=identity_row.user_id::text;
  delete from auth.sessions where user_id=identity_row.user_id;
  return true;
end;
$$;
grant execute on function public.revoke_own_sessions() to authenticated;

create function private.cleanup_account_data(actor uuid, github_id text) returns void
language plpgsql security definer set search_path='' as $$
begin
  -- M05+ must extend cleanup before adding owned data; preserve justified history, not blind cascades.
  delete from private.account_requests where auth_user_id=actor;
  delete from auth.refresh_tokens where user_id=actor::text;
  delete from auth.sessions where user_id=actor;
  delete from auth.users where id=actor;
  delete from public.profiles p where p.github_id=cleanup_account_data.github_id;
end;
$$;
create function public.close_own_account(confirmation text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare identity_row record; mapped_id text;
begin
  if confirmation is distinct from 'CLOSE' then raise exception using errcode='22023',message='Explicit account closure confirmation is required.';end if;
  perform 1 from auth.users where id=auth.uid() for update;
  select * into identity_row from private.github_identity();
  perform pg_advisory_xact_lock(hashtextextended('tryit:github:' || identity_row.provider_id,0));
  select github_id into mapped_id from private.accounts where auth_user_id=identity_row.user_id for update;
  if found and mapped_id<>identity_row.provider_id then raise exception using errcode='42501',message='Account mapping requires review before closure.';end if;
  insert into private.account_closures(github_hash) values(private.identity_hash(identity_row.provider_id)) on conflict do nothing;
  perform private.cleanup_account_data(identity_row.user_id,identity_row.provider_id);
  return '{"closed":true}'::jsonb;
end;
$$;
grant execute on function public.close_own_account(text) to authenticated;

create function public.get_account_requests() returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;
begin
  select user_id into actor from private.github_identity();
  return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'category',r.category,'note',r.note,'state',r.state,'createdAt',r.created_at) order by r.created_at desc)
    from (select * from private.account_requests where auth_user_id=actor order by created_at desc,id limit 20) r),'[]'::jsonb);
end;
$$;
create function public.submit_account_request(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid; request_row private.account_requests%rowtype; request_id uuid;
begin
  select user_id into actor from private.github_identity();
  if jsonb_typeof(input) is distinct from 'object' then raise exception using errcode='22023',message='Invalid account request.';end if;
  if (select count(*) from jsonb_object_keys(input))<>3 or not(input ?& array['requestId','category','note'])
    or jsonb_typeof(input->'requestId') is distinct from 'string' or jsonb_typeof(input->'category') is distinct from 'string'
    or jsonb_typeof(input->'note') is distinct from 'string' or input->>'category' not in ('privacy','account_review','urgent_safety')
    or char_length(btrim(input->>'note')) not between 1 and 1000 then
    raise exception using errcode='22023',message='Choose an account request category and a note of 1 to 1000 characters.';
  end if;
  request_id:=(input->>'requestId')::uuid;
  perform 1 from auth.users where id=actor for update;
  -- Recheck the session after serializing with closure/revocation.
  perform 1 from private.github_identity();
  select * into request_row from private.account_requests where id=request_id;
  if found then
    if request_row.auth_user_id<>actor or request_row.category<>input->>'category' or request_row.note<>btrim(input->>'note') then
      raise exception using errcode='40001',message='This request identifier is already used.';
    end if;
  else
    if (select count(*) from private.account_requests where auth_user_id=actor and created_at>now()-interval '1 hour')>=5 then
      raise exception using errcode='54000',message='Account request limit reached. Try again later.';
    end if;
    insert into private.account_requests(id,auth_user_id,category,note) values(request_id,actor,input->>'category',btrim(input->>'note')) returning * into request_row;
  end if;
  return jsonb_build_object('id',request_row.id,'state',request_row.state);
end;
$$;
grant execute on function public.get_account_requests(),public.submit_account_request(jsonb) to authenticated;

create function private.operator_change_account(target_user_id uuid, field text, new_value text, reason text) returns void
language plpgsql security definer set search_path='' as $$
declare account_row private.accounts%rowtype; previous text;
begin
  if session_user not in ('postgres','supabase_admin') then raise exception using errcode='42501',message='Trusted database operator required.';end if;
  if char_length(btrim(reason)) not between 1 and 500 or reason is null or field is null or new_value is null
    or not((field='role' and new_value in ('member','admin')) or (field='status' and new_value in ('active','suspended'))) then
    raise exception using errcode='22023',message='Invalid operator change or reason.';
  end if;
  perform 1 from auth.users where id=target_user_id for update;
  select * into account_row from private.accounts where auth_user_id=target_user_id for update;
  if not found or account_row.status='closed' or exists(select 1 from private.account_closures where github_hash=private.identity_hash(account_row.github_id)) then
    raise exception using errcode='42501',message='An existing non-closed account is required.';
  end if;
  if new_value in ('active','admin') and (not exists(select 1 from auth.identities i join auth.users u on u.id=i.user_id
      where i.user_id=target_user_id and i.provider='github' and i.provider_id=account_row.github_id and i.identity_data->>'sub'=account_row.github_id and u.deleted_at is null
        and (u.banned_until is null or u.banned_until<=now()))
    or (select count(*) from auth.identities where user_id=target_user_id)<>1
    or not exists(select 1 from auth.sessions where user_id=target_user_id and (not_after is null or not_after>now()))
    or (new_value='admin' and account_row.status<>'active')) then
    raise exception using errcode='42501',message='Recovery requires the same verified GitHub identity, active account and current session.';
  end if;
  previous:=case when field='role' then account_row.role else account_row.status end;
  if field='role' then update private.accounts set role=new_value where auth_user_id=target_user_id;
  else update private.accounts set status=new_value,role='member' where auth_user_id=target_user_id;end if;
  insert into private.account_operator_events(target_hash,operator,field,previous_value,new_value,reason)
    values(sha256(convert_to(target_user_id::text,'UTF8')),session_user,field,previous,new_value,btrim(reason));
end;
$$;
revoke all on function private.operator_change_account(uuid,text,text,text) from public,anon,authenticated,service_role,supabase_auth_admin;

create function private.operator_review_account_request(request_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if session_user not in ('postgres','supabase_admin') then raise exception using errcode='42501',message='Trusted database operator required.';end if;
  update private.account_requests set state='reviewed' where id=request_id;
  if not found then raise exception using errcode='22023',message='Unknown account request.';end if;
end;
$$;
revoke all on function private.operator_review_account_request(uuid) from public,anon,authenticated,service_role,supabase_auth_admin;
commit;
