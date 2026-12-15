-- Recovery: forward-fix live data; local replay only through the guarded disposable wrapper.
-- Deploy Auth hooks/provider restrictions before opening sign-in. Never drop populated mappings.
begin;
create table public.profiles (
  github_id text primary key check (github_id ~ '^[1-9][0-9]{0,19}$'),
  github_username text not null check (github_username ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$'),
  display_name text not null check (char_length(display_name) between 1 and 80 and display_name = btrim(display_name))
);
create unique index profiles_current_username on public.profiles (lower(github_username));
create table private.accounts (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  github_id text not null unique references public.profiles(github_id),
  status text not null default 'active' check (status in ('pending', 'active', 'suspended', 'closed')),
  role text not null default 'member' check (role in ('member', 'admin')),
  activated_at timestamptz not null default now()
);
alter table private.accounts enable row level security;
alter table public.profiles enable row level security;
revoke all on private.accounts, public.profiles from public, anon, authenticated, service_role;
grant select on public.profiles to anon, authenticated;

create function private.profile_visible(target text, username text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from private.accounts a join auth.identities i on i.user_id = a.auth_user_id
    where a.github_id = target and a.status = 'active' and i.provider = 'github' and i.provider_id = target
      and i.identity_data->>'sub' = target and i.identity_data->>'user_name' = username
      and (select count(*) from auth.identities all_identities where all_identities.user_id = a.auth_user_id) = 1);
$$;
grant execute on function private.profile_visible(text, text) to anon, authenticated;
create policy visible_profiles on public.profiles for select to anon, authenticated
  using (private.profile_visible(github_id, github_username));

create function private.github_identity() returns table (user_id uuid, provider_id text, username text, initial_name text)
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
    left(coalesce(nullif(btrim(regexp_replace(identity_row.identity_data->>'full_name', '[[:space:]]+', ' ', 'g')), ''),
      identity_row.identity_data->>'user_name'), 80);
end;
$$;

create function public.activate_github_account() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  identity_row record;
  account_row private.accounts%rowtype;
  profile_row public.profiles%rowtype;
begin
  -- Lock the Auth owner first so duplicate callbacks serialize before either creates a profile.
  perform 1 from auth.users where id = auth.uid() for update;
  select * into identity_row from private.github_identity();
  select * into account_row from private.accounts where auth_user_id = identity_row.user_id for update;
  if found then
    if account_row.github_id <> identity_row.provider_id then
      raise exception using errcode = '42501', message = 'Account mapping conflict. Sign in again or request review.';
    end if;
    if account_row.status <> 'active' then
      return jsonb_build_object('status', account_row.status);
    end if;
    update public.profiles set github_username = identity_row.username where github_id = account_row.github_id;
  else
    if exists(select 1 from private.accounts where github_id = identity_row.provider_id)
      or exists(select 1 from public.profiles where github_id = identity_row.provider_id) then
      raise exception using errcode = '42501', message = 'Account mapping conflict. Sign in again or request review.';
    end if;
    insert into public.profiles values (identity_row.provider_id, identity_row.username, identity_row.initial_name);
    insert into private.accounts (auth_user_id, github_id) values (identity_row.user_id, identity_row.provider_id)
      returning * into account_row;
  end if;
  select * into strict profile_row from public.profiles where github_id = account_row.github_id;
  return jsonb_build_object('status', 'active', 'profile', jsonb_build_object(
    'displayName', profile_row.display_name, 'githubId', profile_row.github_id, 'githubUsername', profile_row.github_username));
exception when unique_violation then
  raise exception using errcode = '42501', message = 'Account mapping conflict. Sign in again or request review.';
end;
$$;
grant execute on function public.activate_github_account() to authenticated;

create function private.require_active_member(admin_required boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare identity_row record; account_row private.accounts%rowtype;
begin
  select * into identity_row from private.github_identity();
  select * into account_row from private.accounts where auth_user_id = identity_row.user_id for share;
  if not found or account_row.github_id <> identity_row.provider_id or account_row.status <> 'active'
    or (admin_required and account_row.role <> 'admin') then
    raise exception using errcode = '42501', message = 'This action is unavailable for this account.';
  end if;
  return account_row.auth_user_id;
end;
$$;

create function private.before_user_created(event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if event->'user'->'app_metadata'->>'provider' is distinct from 'github'
    or event->'user'->'app_metadata'->'providers' is distinct from '["github"]'::jsonb
    or coalesce((event->'user'->>'is_anonymous')::boolean, false) then
    return '{"error":{"http_code":403,"message":"GitHub sign-in is required."}}'::jsonb;
  end if;
  return '{}'::jsonb;
end;
$$;
create function private.github_access_token(event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare claims jsonb := event->'claims'; subject uuid := (event->>'user_id')::uuid;
begin
  if event->>'authentication_method' not in ('oauth', 'token_refresh')
    or event->>'authentication_method' is null
    or (select count(*) from auth.identities where user_id = subject) <> 1
    or not exists(select 1 from auth.identities where user_id = subject and provider = 'github')
    or not jsonb_path_exists(coalesce(claims->'amr', '[]'::jsonb), '$[*] ? (@.method == "oauth")') then
    return '{"error":{"http_code":403,"message":"GitHub sign-in is required."}}'::jsonb;
  end if;
  claims := claims || '{"email":"","phone":"","user_metadata":{},"app_metadata":{"provider":"github","providers":["github"]}}'::jsonb;
  return jsonb_build_object('claims', claims);
end;
$$;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.before_user_created(jsonb), private.github_access_token(jsonb) to supabase_auth_admin;

-- Reject manual/automatic cross-provider links and same-user identity collisions even if UI is bypassed.
create function private.guard_github_identity() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if exists(select 1 from auth.users where id = old.user_id) then
      raise exception using errcode = '42501', message = 'Identity unlinking is disabled.';
    end if;
    return old;
  end if;
  perform 1 from auth.users where id = new.user_id for update;
  if new.provider <> 'github' or (tg_op = 'UPDATE' and (new.provider_id <> old.provider_id or new.user_id <> old.user_id))
    or exists(select 1 from auth.identities where user_id = new.user_id and id <> new.id) then
    raise exception using errcode = '42501', message = 'Only one GitHub identity is permitted.';
  end if;
  return new;
end;
$$;
create trigger tryit_github_identity before insert or update or delete on auth.identities
  for each row execute function private.guard_github_identity();

create function private.guard_auth_credentials() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.encrypted_password, '') <> '' or coalesce(new.phone, '') <> '' or coalesce(new.phone_change, '') <> ''
    or coalesce(new.email_change, '') <> '' then
    raise exception using errcode = '42501', message = 'Alternate credentials and contact changes are disabled.';
  end if;
  return new;
end;
$$;
create trigger tryit_no_alternate_credentials before insert or update on auth.users
  for each row execute function private.guard_auth_credentials();
commit;
