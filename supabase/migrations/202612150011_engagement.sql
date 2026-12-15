-- Recovery: disable affected RPC grants and forward-fix; retain vote intervals and click deduplication.
-- btree_gist is a bundled PostgreSQL extension, used only for exact UUID/range exclusion.
begin;
create extension if not exists btree_gist with schema extensions;
create table private.vote_pairs (
 project_id uuid not null references private.projects(id),
 voter_id uuid not null references private.accounts(auth_user_id),
 revision integer not null default 0 check(revision>=0),
 primary key(project_id,voter_id)
);
create table private.vote_intervals (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null,
 voter_id uuid not null,
 cast_at timestamptz not null default clock_timestamp(),
 removed_at timestamptz,
 invalidated boolean not null default false,
 foreign key(project_id,voter_id) references private.vote_pairs(project_id,voter_id),
 check(removed_at is null or removed_at>=cast_at),
 exclude using gist(project_id extensions.gist_uuid_ops with =, voter_id extensions.gist_uuid_ops with =, tstzrange(cast_at,removed_at,'[)') with &&)
);
create unique index vote_one_open on private.vote_intervals(project_id,voter_id) where removed_at is null;
create index vote_history_voter on private.vote_intervals(voter_id,project_id);
create table private.vote_requests (
 actor_id uuid not null references private.accounts(auth_user_id),
 request_id uuid not null,
 project_id uuid not null references private.projects(id),
 input_hash bytea not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(actor_id,request_id)
);
create index vote_requests_rate on private.vote_requests(actor_id,created_at);
create table private.try_clicks (
 project_id uuid not null references private.projects(id),
 actor_id uuid not null references private.accounts(auth_user_id),
 first_clicked_at timestamptz not null default clock_timestamp(),
 primary key(project_id,actor_id)
);
create index try_clicks_actor on private.try_clicks(actor_id,project_id);
create index try_clicks_dates on private.try_clicks(project_id,first_clicked_at);
alter table private.vote_pairs enable row level security;
alter table private.vote_intervals enable row level security;
alter table private.vote_requests enable row level security;
alter table private.try_clicks enable row level security;
revoke all on private.vote_pairs,private.vote_intervals,private.vote_requests,private.try_clicks from public,anon,authenticated,service_role;

create function private.immutable_vote_interval() returns trigger language plpgsql set search_path='' as $$
begin
 if new.id<>old.id or new.project_id<>old.project_id or new.voter_id<>old.voter_id or new.cast_at<>old.cast_at
  or (old.removed_at is not null and new.removed_at is distinct from old.removed_at) then
  raise exception using errcode='22023',message='Vote history is immutable.';end if;
 return new;
end;$$;
create trigger immutable_vote_interval before update on private.vote_intervals for each row execute function private.immutable_vote_interval();

create function private.lock_engagement_target(project uuid, allow_owner boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid;maker uuid;p private.projects%rowtype;
begin
 perform 1 from auth.users where id=auth.uid() for update;
 actor:=private.require_active_member();
 select owner_id into maker from private.projects where id=project;
 perform 1 from private.accounts where auth_user_id=maker for share;
 select * into p from private.projects where id=project for update;
 if not found or p.owner_id is distinct from maker or not exists(select 1 from public.project_listings where project_id=project)
  or (not allow_owner and p.owner_id=actor) then
  raise exception using errcode='42501',message='This action is unavailable for this project.';end if;
 return actor;
end;$$;

create function private.eligible_engagement_account(actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.accounts a join public.profiles p on p.github_id=a.github_id
  where a.auth_user_id=actor and a.status='active' and private.profile_visible(p.github_id,p.github_username));
$$;
create function private.engagement_json(project uuid,actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare p private.projects%rowtype;result jsonb;clicks jsonb;
begin
 select * into p from private.projects where id=project;
 if not found or not exists(select 1 from public.project_listings where project_id=project) then return null;end if;
 result:=jsonb_build_object('projectId',project,'asOf',clock_timestamp(),'publishedAt',p.first_published_at,
  'votes',(select count(*) from private.vote_intervals v where v.project_id=project and v.removed_at is null and not v.invalidated
   and v.voter_id<>p.owner_id and private.eligible_engagement_account(v.voter_id)),
  'ownVote',case when actor is null then null else jsonb_build_object(
   'on',exists(select 1 from private.vote_intervals v where v.project_id=project and v.voter_id=actor and v.removed_at is null and not v.invalidated),
   'revision',coalesce((select revision from private.vote_pairs where project_id=project and voter_id=actor),0)) end,'clicks',null);
 if actor=p.owner_id then
  with eligible as(select c.first_clicked_at,(c.first_clicked_at at time zone 'Asia/Kolkata')::date as day
   from private.try_clicks c where c.project_id=project and c.actor_id<>p.owner_id and private.eligible_engagement_account(c.actor_id)),
  days as(select day,count(*) as accounts from eligible group by day), recent as(select * from days order by day desc limit 31)
  select jsonb_build_object('accounts',(select count(*) from eligible),'firstDate',(select min(day) from eligible),
   'lastDate',(select max(day) from eligible),'dates',coalesce((select jsonb_agg(jsonb_build_object('date',day,'accounts',accounts) order by day desc) from recent),'[]'),
   'moreDates',(select count(*)>31 from days)) into clicks;
  result:=jsonb_set(result,'{clicks}',clicks);
 end if;
 return result;
end;$$;

create function public.get_project_engagement(project_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if auth.uid() is not null then actor:=private.require_active_member();end if;
 return private.engagement_json(project_id,actor);
end;$$;
grant execute on function public.get_project_engagement(uuid) to anon,authenticated;

create function public.set_project_vote(input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid;project uuid;request uuid;expected numeric;pair private.vote_pairs%rowtype;receipt private.vote_requests%rowtype;open_vote private.vote_intervals%rowtype;stamp timestamptz;payload bytea;wanted boolean;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['projectId','requestId','on','expectedRevision'])
  or (select count(*) from jsonb_object_keys(input))<>4
  or jsonb_typeof(input->'on') is distinct from 'boolean' or jsonb_typeof(input->'expectedRevision') is distinct from 'number'
  or jsonb_typeof(input->'projectId') is distinct from 'string' or jsonb_typeof(input->'requestId') is distinct from 'string'
  or coalesce(input->>'projectId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  or coalesce(input->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
  raise exception using errcode='22023',message='Invalid vote request.';end if;
 expected:=(input->>'expectedRevision')::numeric;
 if expected<0 or expected>2147483646 or expected<>trunc(expected) then raise exception using errcode='22023',message='Invalid vote revision.';end if;
 project:=(input->>'projectId')::uuid;request:=(input->>'requestId')::uuid;wanted:=(input->>'on')::boolean;
 actor:=private.lock_engagement_target(project);
 payload:=sha256(convert_to(input::text,'UTF8'));
 select * into receipt from private.vote_requests where actor_id=actor and request_id=request;
 if found then
  if receipt.project_id<>project or receipt.input_hash<>payload then raise exception using errcode='22023',message='Vote request ID was reused.';end if;
  return private.engagement_json(project,actor);
 end if;
 if (select count(*) from private.vote_requests where actor_id=actor and created_at>clock_timestamp()-interval '1 minute')>=60 then
  raise exception using errcode='54000',message='Too many vote requests. Wait a minute and retry.';end if;
 insert into private.vote_pairs(project_id,voter_id) values(project,actor) on conflict do nothing;
 select * into pair from private.vote_pairs where project_id=project and voter_id=actor for update;
 if pair.revision<>expected then raise exception using errcode='40001',message='Vote changed. Reload and reconcile.';end if;
 select * into open_vote from private.vote_intervals where project_id=project and voter_id=actor and removed_at is null for update;
 if found and open_vote.invalidated then raise exception using errcode='42501',message='This vote is restricted.';end if;
 if wanted and open_vote.id is null then
  select greatest(clock_timestamp(),coalesce(max(removed_at),'-infinity'::timestamptz)) into stamp from private.vote_intervals where project_id=project and voter_id=actor;
  insert into private.vote_intervals(project_id,voter_id,cast_at) values(project,actor,stamp);
  update private.vote_pairs set revision=revision+1 where project_id=project and voter_id=actor;
 elsif not wanted and open_vote.id is not null then
  update private.vote_intervals set removed_at=greatest(clock_timestamp(),cast_at) where id=open_vote.id;
  update private.vote_pairs set revision=revision+1 where project_id=project and voter_id=actor;
 end if;
 insert into private.vote_requests(actor_id,request_id,project_id,input_hash) values(actor,request,project,payload);
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 return private.engagement_json(project,actor);
end;$$;
grant execute on function public.set_project_vote(jsonb) to authenticated;

create function public.record_project_click(project_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid;added integer;
begin
 actor:=private.lock_engagement_target(project_id);
 insert into private.try_clicks(project_id,actor_id) values(project_id,actor) on conflict do nothing;
 get diagnostics added=row_count;
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 return added=1;
end;$$;
grant execute on function public.record_project_click(uuid) to authenticated;

create function private.engagement_account_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from private.vote_requests where actor_id=old.auth_user_id;
 delete from private.try_clicks where actor_id=old.auth_user_id;
 delete from private.vote_intervals where voter_id=old.auth_user_id;
 delete from private.vote_pairs where voter_id=old.auth_user_id;
 return old;
end;$$;
create trigger engagement_account_cleanup before delete on private.accounts for each row execute function private.engagement_account_cleanup();
create function private.engagement_project_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.state='deleted' then
  delete from private.vote_requests where project_id=new.id;
  delete from private.try_clicks where project_id=new.id;
  delete from private.vote_intervals where project_id=new.id;
  delete from private.vote_pairs where project_id=new.id;
 end if;
 return new;
end;$$;
create trigger engagement_project_cleanup after update on private.projects for each row execute function private.engagement_project_cleanup();
commit;
