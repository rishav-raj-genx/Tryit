-- Recovery: preserve profiles/mappings and forward-fix this RPC. Never drop populated account data.
begin;
alter table private.accounts add column name_revision integer not null default 0 check (name_revision >= 0);

create function private.normalize_display_name(value text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(normalize(value, NFC),
    '[' || U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF' || ']+', ' ', 'g'));
$$;

create function public.get_own_profile() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := private.require_active_member(); result jsonb;
begin
  select jsonb_build_object('revision', a.name_revision, 'profile', jsonb_build_object(
    'displayName', p.display_name, 'githubId', p.github_id, 'githubUsername', p.github_username)) into result
  from private.accounts a join public.profiles p on p.github_id = a.github_id
  where a.auth_user_id = actor and private.profile_visible(p.github_id, p.github_username);
  if result is null then
    raise exception using errcode = '42501', message = 'Your GitHub identity must be verified again.';
  end if;
  return result;
end;
$$;
grant execute on function public.get_own_profile() to authenticated;

create function public.update_display_name(input jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid; account_row private.accounts%rowtype; name text; revision numeric;
begin
  if jsonb_typeof(input) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Only displayName and expectedRevision are accepted.';
  end if;
  if not (input ?& array['displayName', 'expectedRevision']) or (select count(*) from jsonb_object_keys(input)) <> 2
    or jsonb_typeof(input->'displayName') is distinct from 'string'
    or jsonb_typeof(input->'expectedRevision') is distinct from 'number' then
    raise exception using errcode = '22023', message = 'Only displayName and expectedRevision are accepted.';
  end if;
  name := private.normalize_display_name(input->>'displayName');
  revision := (input->>'expectedRevision')::numeric;
  if char_length(name) not between 1 and 80 or name ~ '[[:cntrl:]]'
    or revision < 0 or revision > 2147483647 or revision <> trunc(revision) then
    raise exception using errcode = '22023', message = 'Use a plain-text display name of 1 to 80 characters and a current revision.';
  end if;
  -- Match activation's lock order before taking the shared active-account lock.
  perform 1 from auth.users where id = auth.uid() for update;
  actor := private.require_active_member();
  select * into strict account_row from private.accounts where auth_user_id = actor for update;
  if account_row.name_revision <> revision then
    raise exception using errcode = '40001', message = 'A newer display name has been saved. Load the current name and try again.';
  end if;
  if not exists(select 1 from public.profiles p where p.github_id = account_row.github_id
    and private.profile_visible(p.github_id, p.github_username)) then
    raise exception using errcode = '42501', message = 'Your GitHub identity must be verified again.';
  end if;
  update public.profiles set display_name = name where github_id = account_row.github_id and display_name is distinct from name;
  if found then
    update private.accounts set name_revision = name_revision + 1 where auth_user_id = actor;
  end if;
  return public.get_own_profile();
end;
$$;
grant execute on function public.update_display_name(jsonb) to authenticated;
commit;
