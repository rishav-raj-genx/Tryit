-- Recovery: forward-fix these helpers; preserve mappings, selected names and closure markers.
-- Rebuild only the guarded disposable target. No destructive rollback of populated profiles.
begin;
create function private.default_display_name(value text, username text) returns text
language sql immutable set search_path='' as $$
  select case when coalesce(private.normalize_display_name(value), '') = ''
    or private.normalize_display_name(value) ~ '[[:cntrl:]]' then username
    else left(private.normalize_display_name(value), 80) end;
$$;
create or replace function private.github_identity() returns table (user_id uuid, provider_id text, username text, initial_name text)
language plpgsql security definer set search_path = '' as $$
declare
  claims jsonb := auth.jwt();
  subject uuid := auth.uid();
  identity_row auth.identities%rowtype;
begin
  if subject is null or claims->>'role' is distinct from 'authenticated'
    or coalesce((claims->>'exp')::numeric, 0) <= extract(epoch from now())
    or claims->'app_metadata'->>'provider' is distinct from 'github'
    or claims->'app_metadata'->'providers' is distinct from '["github"]'::jsonb
    or not jsonb_path_exists(coalesce(claims->'amr', '[]'::jsonb), '$[*] ? (@.method == "oauth")')
    or not exists(select 1 from auth.sessions s where s.id = (claims->>'session_id')::uuid
      and s.user_id = subject and (s.not_after is null or s.not_after > now()))
    or not exists(select 1 from auth.users u where u.id = subject and u.deleted_at is null
      and not coalesce(u.is_anonymous, false) and (u.banned_until is null or u.banned_until <= now())) then
    raise exception using errcode = '42501', message = 'A current GitHub session is required.';
  end if;
  if (select count(*) from auth.identities i where i.user_id = subject) <> 1 then
    raise exception using errcode = '42501', message = 'GitHub identity is missing or ambiguous.';
  end if;
  select * into identity_row from auth.identities i where i.user_id = subject;
  if identity_row.provider <> 'github' or identity_row.provider_id !~ '^[1-9][0-9]{0,19}$'
    or identity_row.identity_data->>'sub' is distinct from identity_row.provider_id
    or coalesce(identity_row.identity_data->>'user_name', '') !~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$' then
    raise exception using errcode = '42501', message = 'GitHub identity is missing or ambiguous.';
  end if;
  return query select subject, identity_row.provider_id, identity_row.identity_data->>'user_name',
    private.default_display_name(identity_row.identity_data->>'full_name', identity_row.identity_data->>'user_name');
end;
$$;

create or replace function private.profile_visible(target text, username text) returns boolean
language sql stable security definer set search_path='' as $$
  select not exists(select 1 from private.account_closures where github_hash=private.identity_hash(target))
    and not exists(select 1 from auth.identities other where other.provider='github'
      and other.provider_id<>target and lower(other.identity_data->>'user_name')=lower(username))
    and exists(select 1 from private.accounts a join auth.identities i on i.user_id=a.auth_user_id
      join auth.users u on u.id=a.auth_user_id
      where a.github_id=target and a.status='active' and i.provider='github' and i.provider_id=target
        and i.identity_data->>'sub'=target and i.identity_data->>'user_name'=username
        and u.deleted_at is null and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until<=now())
        and (select count(*) from auth.identities all_identities where all_identities.user_id=a.auth_user_id)=1);
$$;
create or replace function private.require_active_member(admin_required boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare identity_row record; account_row private.accounts%rowtype;
begin
  select * into identity_row from private.github_identity();
  select * into account_row from private.accounts where auth_user_id=identity_row.user_id for share;
  if not found or account_row.github_id<>identity_row.provider_id or account_row.status<>'active'
    or not private.profile_visible(identity_row.provider_id, identity_row.username)
    or (admin_required and account_row.role<>'admin')
    or exists(select 1 from private.account_closures where github_hash=private.identity_hash(identity_row.provider_id)) then
    raise exception using errcode='42501',message='This action is unavailable for this account.';
  end if;
  return account_row.auth_user_id;
end;
$$;
create or replace function public.activate_github_account() returns jsonb language plpgsql security definer set search_path='' as $$
declare identity_row record; result jsonb;
begin
  perform 1 from auth.users where id=auth.uid() for update;
  select * into identity_row from private.github_identity();
  perform pg_advisory_xact_lock(hashtextextended('tryit:github:' || identity_row.provider_id,0));
  if exists(select 1 from private.account_closures where github_hash=private.identity_hash(identity_row.provider_id)) then
    raise exception using errcode='42501',message='This account is closed and cannot reactivate.';
  end if;
  if exists(select 1 from auth.identities other where other.provider='github'
    and other.provider_id<>identity_row.provider_id
    and lower(other.identity_data->>'user_name')=lower(identity_row.username)) then
    raise exception using errcode='42501',message='GitHub identity is ambiguous. Request review or sign in again.';
  end if;
  result:=private.activate_github_account_base();
  if result->>'status'<>'active' then result:=result || jsonb_build_object('githubId',identity_row.provider_id);end if;
  return result;
end;
$$;
grant execute on function public.activate_github_account() to authenticated;

-- Repair only names that cannot satisfy the public name contract; keep legitimate owner choices.
update public.profiles set display_name=private.default_display_name(display_name, github_username)
  where coalesce(private.normalize_display_name(display_name), '')='' or display_name ~ '[[:cntrl:]]';
commit;
