-- Recovery: disable project RPC execution and forward-fix; preserve first publication,
-- duplicate tombstones, drafts and restrictions. Never drop populated project history.
begin;
create table private.projects (
  id uuid primary key,
  owner_id uuid references auth.users(id),
  maker_github_id text,
  maker_key bytea not null,
  state text not null default 'draft' check (state in ('draft','published','withdrawn','deleted')),
  visibility text not null default 'visible' check (visibility in ('visible','hidden','removed')),
  revision integer not null default 0 check (revision >= 0),
  title text not null default '', tagline text not null default '', description text not null default '',
  tags text[] not null default '{}', live_url text not null default '', repository_url text not null default '',
  repository_id text check (repository_id ~ '^[1-9][0-9]{0,19}$'),
  repository_checked_at timestamptz,
  repository_key bytea, repository_identity_key bytea, demo_key bytea,
  first_published_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (state not in ('published','withdrawn') or first_published_at is not null),
  check (first_published_at is null or (repository_key is not null and demo_key is not null)),
  check (state='deleted' or (owner_id is not null and maker_github_id is not null)),
  check (char_length(title)<=60 and char_length(tagline)<=120 and char_length(description)<=4000 and cardinality(tags)<=5)
);
create unique index projects_owner_repository on private.projects(maker_key,repository_key) where first_published_at is not null;
create unique index projects_owner_demo on private.projects(maker_key,demo_key) where first_published_at is not null;
create unique index projects_owner_repository_identity on private.projects(maker_key,repository_identity_key) where first_published_at is not null;
create index projects_recent on private.projects(first_published_at desc,id desc) where state='published' and visibility='visible';
create index projects_owner on private.projects(owner_id,updated_at desc,id);
create table private.project_requests (
  actor uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  project_id uuid not null references private.projects(id),
  input_hash bytea not null,
  result jsonb not null,
  primary key(actor,request_id)
);
alter table private.projects enable row level security;
alter table private.project_requests enable row level security;
revoke all on private.projects,private.project_requests from public,anon,authenticated,service_role;

create function private.project_text(value text, maximum integer, multiline boolean default false) returns text
language plpgsql immutable set search_path='' as $$
declare result text;
begin
  if value is null then raise exception using errcode='22023',message='Invalid project text.';end if;
  result:=btrim(normalize(replace(replace(value,E'\r\n',E'\n'),E'\r',E'\n'),NFC),
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
  if char_length(result)>maximum or (case when multiline then replace(replace(result,E'\n',''),E'\t','') else result end) ~ '[[:cntrl:]]'
    or result ~ U&'[\0080-\009F\00AD\0600-\0605\061C\06DD\070F\0890-\0891\08E2\180E\200B-\200F\202A-\202E\2060-\2064\2066-\206F\FEFF\FFF9-\FFFB\+0110BD\+0110CD\+013430-\+01343F\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0001\+0E0020-\+0E007F]' then
    raise exception using errcode='22023',message='Invalid project text.';
  end if;
  return result;
end;
$$;
create function private.project_url(value text, repository boolean) returns text
language plpgsql immutable set search_path='' as $$
declare authority text; host text; pathname text; parts text[]; repo text;
begin
  if value is null then raise exception using errcode='22023',message='Invalid project URL.';end if;
  if value='' then return '';end if;
  if char_length(value)>2048 or value !~ '^https://' or value ~ '[[:space:][:cntrl:]\\%?#]' then
    raise exception using errcode='22023',message='Invalid project URL.';
  end if;
  authority:=split_part(substr(value,9),'/',1);
  host:=lower(regexp_replace(authority,':443$',''));
  pathname:=substr(value,9+char_length(authority));
  if pathname='' then pathname:='/';end if;
  if pathname ~ '(^|/)\.{1,2}(/|$)' then raise exception using errcode='22023',message='Invalid project URL.';end if;
  if repository then
    if lower(authority)<>'github.com' then raise exception using errcode='22023',message='Use a GitHub repository URL.';end if;
    parts:=string_to_array(regexp_replace(pathname,'/$',''),'/');
    repo:=regexp_replace(parts[3],'\.git$','','i');
    if cardinality(parts)<>3 or coalesce(parts[2],'') !~ '^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$'
      or coalesce(repo,'') !~ '^[A-Za-z0-9_.-]{1,100}$' or repo in ('.','..') then
      raise exception using errcode='22023',message='Use a GitHub repository URL.';
    end if;
    return 'https://github.com/'||lower(parts[2])||'/'||lower(repo);
  end if;
  if char_length(host)>253 or host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
    or host ~ '(^|\.)(localhost|local|localdomain|lan|home|internal|invalid|test)$' or pathname !~ '^/[A-Za-z0-9/_~.!$&''()*+,;=:@-]*$' then
    raise exception using errcode='22023',message='Use a public HTTPS demo URL.';
  end if;
  return 'https://'||host||regexp_replace(pathname,'/+$','');
end;
$$;
create function private.project_fields(input jsonb, publication boolean default false) returns jsonb
language plpgsql immutable set search_path='' as $$
declare title text; tagline text; description text; tags text[]:='{}'; tag jsonb; normalized text; live text; repo text;
begin
  if jsonb_typeof(input) is distinct from 'object' or exists(select 1 from jsonb_object_keys(input) k where k not in ('title','tagline','description','tags','liveUrl','repositoryUrl'))
    or exists(select 1 from jsonb_each(input) e where e.key<>'tags' and jsonb_typeof(e.value)<>'string')
    or (input ? 'tags' and jsonb_typeof(input->'tags') is distinct from 'array') then
    raise exception using errcode='22023',message='Invalid project fields.';
  end if;
  title:=private.project_text(coalesce(input->>'title',''),60);
  tagline:=private.project_text(coalesce(input->>'tagline',''),120);
  description:=private.project_text(coalesce(input->>'description',''),4000,true);
  if jsonb_array_length(coalesce(input->'tags','[]'))>5 then raise exception using errcode='22023',message='Use up to five tags.';end if;
  for tag in select * from jsonb_array_elements(coalesce(input->'tags','[]')) loop
    if jsonb_typeof(tag)<>'string' then raise exception using errcode='22023',message='Invalid tech tag.';end if;
    normalized:=lower(private.project_text(tag#>>'{}',24));
    if normalized='' or normalized !~ '^[[:alnum:] .+#-]+$' or normalized=any(tags) then raise exception using errcode='22023',message='Invalid tech tag.';end if;
    tags:=array_append(tags,normalized);
  end loop;
  live:=private.project_url(coalesce(input->>'liveUrl',''),false);
  repo:=private.project_url(coalesce(input->>'repositoryUrl',''),true);
  if publication and (title='' or tagline='' or description='' or live='' or repo='') then
    raise exception using errcode='22023',message='Complete the project text and both links before publishing.';
  end if;
  return jsonb_build_object('title',title,'tagline',tagline,'description',description,'tags',to_jsonb(tags),'liveUrl',live,'repositoryUrl',repo);
end;
$$;

-- No environment flag, caller-supplied evidence or test success in deployed migrations.
-- 4B/4C must replace this trusted boundary with actual public-repository verification.
create function private.verify_project_repository(input_url text, expected_repository_id text)
returns table(repository_id text, canonical_url text, checked_at timestamptz)
language plpgsql set search_path='' as $$
begin
  raise exception using errcode='55000',message='Repository verification is unavailable. Keep this project as a draft.';
end;
$$;
create function private.project_immutable() returns trigger language plpgsql set search_path='' as $$
begin
  if new.id<>old.id or new.maker_key<>old.maker_key or new.created_at<>old.created_at
    or (new.owner_id is distinct from old.owner_id and not (new.owner_id is null and new.state='deleted'))
    or (new.maker_github_id is distinct from old.maker_github_id and not (new.maker_github_id is null and new.state='deleted'))
    or (old.first_published_at is not null and (new.first_published_at is distinct from old.first_published_at
      or new.demo_key is distinct from old.demo_key or new.repository_identity_key is distinct from old.repository_identity_key)) then
    raise exception using errcode='42501',message='Project identity and first publication are immutable.';
  end if;
  if old.state='deleted' and new.state<>'deleted' then raise exception using errcode='42501',message='Deleted projects cannot be restored.';end if;
  return new;
end;
$$;
create trigger project_immutable before update on private.projects for each row execute function private.project_immutable();

create view public.project_listings with (security_barrier=true) as
  select p.id as project_id,p.title,p.tagline,p.description,p.tags,p.live_url,p.repository_url,p.first_published_at,
    u.github_id as maker_github_id,u.github_username as maker_github_username,u.display_name as maker_display_name
  from private.projects p join public.profiles u on u.github_id=p.maker_github_id
  where p.state='published' and p.visibility='visible' and private.profile_visible(u.github_id,u.github_username);
grant select on public.project_listings to anon,authenticated;

create function private.owned_project_json(p private.projects) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object('projectId',p.id,'revision',p.revision,'state',p.state,'visibility',p.visibility,
    'title',p.title,'tagline',p.tagline,'description',p.description,'tags',p.tags,'liveUrl',p.live_url,
    'repositoryUrl',p.repository_url,'firstPublishedAt',p.first_published_at);
$$;
create function public.get_own_project(project_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(); result jsonb;
begin
  select private.owned_project_json(p) into result from private.projects p
    where p.id=project_id and p.owner_id=actor and p.state<>'deleted';
  return result;
end;
$$;
create function public.list_own_projects() returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(); result jsonb;
begin
  select coalesce(jsonb_agg(private.owned_project_json(p) order by p.updated_at desc,p.id),'[]') into result
    from (select * from private.projects where owner_id=actor and state<>'deleted' order by updated_at desc,id limit 100) p;
  return result;
end;
$$;
grant execute on function public.get_own_project(uuid),public.list_own_projects() to authenticated;

create function public.mutate_project(input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid; github_id text; project uuid; request uuid; expected numeric; operation text;
  p private.projects%rowtype; receipt private.project_requests%rowtype; fields jsonb; result jsonb;
  evidence record; payload_hash bytea; repo_changed boolean; demo_changed boolean; effective boolean:=false;
begin
  if jsonb_typeof(input) is distinct from 'object' then raise exception using errcode='22023',message='Invalid project request.';end if;
  operation:=input->>'action';
  if operation is null or operation not in ('create','save','publish','withdraw','delete')
    or not(input ?& array['action','projectId','requestId','expectedRevision'])
    or exists(select 1 from jsonb_each(input) e where e.key not in ('action','projectId','requestId','expectedRevision')
      and not(e.key='fields' and operation in ('create','save')) and not(e.key='rightsConfirmed' and operation='publish') and not(e.key='confirmation' and operation='delete'))
    or jsonb_typeof(input->'action') is distinct from 'string'
    or jsonb_typeof(input->'projectId') is distinct from 'string' or coalesce(input->>'projectId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or jsonb_typeof(input->'requestId') is distinct from 'string' or coalesce(input->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or jsonb_typeof(input->'expectedRevision') is distinct from 'number' then
    raise exception using errcode='22023',message='Invalid project request.';
  end if;
  expected:=(input->>'expectedRevision')::numeric;
  if expected<0 or expected>2147483647 or expected<>trunc(expected) or (operation='create' and expected<>0) then
    raise exception using errcode='22023',message='Invalid project revision.';
  end if;
  if operation='publish' and input->'rightsConfirmed' is distinct from 'true'::jsonb then
    raise exception using errcode='22023',message='Confirm that you have the right to share this work.';
  end if;
  if operation='delete' and input->'confirmation' is distinct from '"DELETE"'::jsonb then
    raise exception using errcode='22023',message='Explicit project deletion confirmation is required.';
  end if;
  if operation in ('create','save') then fields:=private.project_fields(input->'fields');end if;
  project:=(input->>'projectId')::uuid; request:=(input->>'requestId')::uuid;
  -- Same lock order as activation/name/closure/operator suspension; serialize actor_id writes.
  perform 1 from auth.users where id=auth.uid() for update;
  actor_id:=private.require_active_member();
  select a.github_id into strict github_id from private.accounts a where a.auth_user_id=actor_id;
  payload_hash:=sha256(convert_to(input::text,'UTF8'));
  if operation='create' then
    insert into private.projects(id,owner_id,maker_github_id,maker_key) values(project,actor_id,github_id,private.identity_hash(github_id)) on conflict(id) do nothing;
  end if;
  select * into p from private.projects where id=project for update;
  if not found or p.owner_id is distinct from actor_id then raise exception using errcode='42501',message='This project is unavailable.';end if;
  if p.visibility<>'visible' and operation in ('save','publish') then raise exception using errcode='42501',message='This project is restricted.';end if;
  if p.state='deleted' and operation<>'delete' then raise exception using errcode='42501',message='This project is unavailable.';end if;
  select * into receipt from private.project_requests r where r.actor=actor_id and r.request_id=request;
  if found then
    if receipt.input_hash<>payload_hash or receipt.project_id<>project then raise exception using errcode='22023',message='Request ID was already used for a different mutation.';end if;
    return receipt.result;
  end if;
  if p.state='deleted' then raise exception using errcode='42501',message='This project is unavailable.';end if;
  if p.revision<>expected or (operation='create' and exists(select 1 from private.project_requests r where r.project_id=project)) then
    raise exception using errcode='40001',message='A newer project revision exists. Reload and reconcile your changes.';
  end if;
  if operation in ('create','save') then
    if p.first_published_at is not null then fields:=private.project_fields(fields,true);end if;
    repo_changed:=p.repository_url is distinct from fields->>'repositoryUrl';
    demo_changed:=p.live_url is distinct from fields->>'liveUrl';
    if p.first_published_at is not null and demo_changed then raise exception using errcode='22023',message='A different product cannot inherit this project history.';end if;
    if p.first_published_at is not null and repo_changed then
      select * into evidence from private.verify_project_repository(fields->>'repositoryUrl',p.repository_id);
      if evidence.repository_id is distinct from p.repository_id or evidence.canonical_url is distinct from fields->>'repositoryUrl'
        or evidence.checked_at is null or evidence.checked_at<clock_timestamp()-interval '5 minutes' or evidence.checked_at>clock_timestamp() then
        raise exception using errcode='55000',message='Changed repository identity requires verification.';
      end if;
      p.repository_checked_at:=evidence.checked_at;
    elsif p.first_published_at is null and (repo_changed or demo_changed) then
      p.repository_id:=null; p.repository_checked_at:=null;
    end if;
    effective:=operation='create' or fields is distinct from jsonb_build_object('title',p.title,'tagline',p.tagline,'description',p.description,'tags',p.tags,'liveUrl',p.live_url,'repositoryUrl',p.repository_url);
    p.title:=fields->>'title';p.tagline:=fields->>'tagline';p.description:=fields->>'description';
    select coalesce(array_agg(t),'{}') into p.tags from jsonb_array_elements_text(fields->'tags') t;
    p.live_url:=fields->>'liveUrl';p.repository_url:=fields->>'repositoryUrl';

  elsif operation='publish' then
    if p.state not in ('draft','withdrawn','published') then raise exception using errcode='22023',message='Invalid publication state.';end if;
    fields:=private.project_fields(jsonb_build_object('title',p.title,'tagline',p.tagline,'description',p.description,'tags',p.tags,'liveUrl',p.live_url,'repositoryUrl',p.repository_url),true);
    select * into evidence from private.verify_project_repository(p.repository_url,p.repository_id);
    if evidence.repository_id is null or evidence.repository_id !~ '^[1-9][0-9]{0,19}$' or evidence.canonical_url is distinct from p.repository_url
      or evidence.checked_at is null or evidence.checked_at<clock_timestamp()-interval '5 minutes' or evidence.checked_at>clock_timestamp()
      or (p.repository_id is not null and evidence.repository_id<>p.repository_id) then
      raise exception using errcode='55000',message='A current public repository verification is required.';
    end if;
    effective:=p.state<>'published';
    p.state:='published';p.repository_id:=evidence.repository_id;p.repository_checked_at:=evidence.checked_at;
    p.first_published_at:=coalesce(p.first_published_at,clock_timestamp());
    p.repository_key:=coalesce(p.repository_key,sha256(convert_to(p.repository_url,'UTF8')));
    p.repository_identity_key:=coalesce(p.repository_identity_key,sha256(convert_to(p.repository_id,'UTF8')));
    p.demo_key:=coalesce(p.demo_key,sha256(convert_to(p.live_url,'UTF8')));
  elsif operation='withdraw' then
    if p.state not in ('published','withdrawn') then raise exception using errcode='22023',message='Only a published project can be withdrawn.';end if;
    effective:=p.state='published';p.state:='withdrawn';
  else
    p.state:='deleted';p.title:='';p.tagline:='';p.description:='';p.tags:='{}';p.live_url:='';p.repository_url:='';
    p.repository_id:=null;p.repository_checked_at:=null;effective:=true;
  end if;
  if effective and operation<>'create' then p.revision:=p.revision+1;end if;
  update private.projects set state=p.state,revision=p.revision,title=p.title,tagline=p.tagline,description=p.description,tags=p.tags,
    live_url=p.live_url,repository_url=p.repository_url,repository_id=p.repository_id,repository_checked_at=p.repository_checked_at,
    repository_key=p.repository_key,repository_identity_key=p.repository_identity_key,demo_key=p.demo_key,first_published_at=p.first_published_at,
    updated_at=case when effective then clock_timestamp() else updated_at end where id=project;
  result:=jsonb_build_object('projectId',project,'revision',p.revision,'state',p.state);
  insert into private.project_requests(actor,request_id,project_id,input_hash,result) values(actor_id,request,project,payload_hash,result);
  return result;
end;
$$;
grant execute on function public.mutate_project(jsonb) to authenticated;

create or replace function private.cleanup_account_data(actor uuid, github_id text) returns void
language plpgsql security definer set search_path='' as $$
begin
  -- No media/engagement tables yet. Each later domain must extend this inventory.
  delete from private.project_requests r where r.actor=cleanup_account_data.actor;
  update private.projects p set state='deleted',owner_id=null,maker_github_id=null,revision=revision+1,
    title='',tagline='',description='',tags='{}',live_url='',repository_url='',repository_id=null,repository_checked_at=null,updated_at=clock_timestamp()
    where p.owner_id=cleanup_account_data.actor;
  delete from private.account_requests where auth_user_id=actor;
  delete from auth.refresh_tokens where user_id=actor::text;
  delete from auth.sessions where user_id=actor;
  delete from auth.users where id=actor;
  delete from public.profiles p where p.github_id=cleanup_account_data.github_id;
end;
$$;
commit;
