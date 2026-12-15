-- Recovery: stop repository refresh/publication and forward-fix. Preserve stable IDs, aliases and project history.
-- Never roll back populated project identity or substitute a fixture verifier.
begin;
create or replace function private.project_url(value text, repository boolean) returns text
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
      or coalesce(repo,'') !~ '^[A-Za-z0-9_.-]{1,100}$' or repo in ('.','..') or repo ~* '\.git$' then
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
create table private.repository_cache (
 repository_id text primary key check(repository_id ~ '^[1-9][0-9]{0,15}$' and repository_id::numeric<=9007199254740991),
 snapshot jsonb,etag text,resource_path text,checked_at timestamptz,last_attempt_at timestamptz,
 last_error text check(last_error in ('inaccessible','identity_mismatch','rate_limited','unavailable','malformed')),
 suppressed boolean not null default false
);
create table private.repository_aliases (
 alias text primary key,repository_id text not null references private.repository_cache(repository_id),
 checked_at timestamptz not null,status text not null check(status in ('verified','inaccessible','identity_mismatch')),
 check(alias<>'' and alias=private.project_url(alias,true))
);
create table private.repository_accounts (
 actor uuid primary key references auth.users(id) on delete cascade,
 window_start timestamptz not null default clock_timestamp(),admissions integer not null default 0,attempts integer not null default 0,last_admitted timestamptz
);
create table private.repository_jobs (
 id uuid primary key default gen_random_uuid(),key text not null,alias text not null,expected_id text,
 actor uuid references auth.users(id) on delete set null,status text not null default 'running' check(status in ('running','done')),
 created_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null default clock_timestamp()+interval '15 seconds',
 attempts integer not null default 0,observed boolean not null default false,outcome text,repository_id text,etag text,resource_path text
);
create unique index repository_running_key on private.repository_jobs(key) where status='running';
create table private.repository_tickets (
 id uuid primary key default gen_random_uuid(),actor uuid not null references auth.users(id) on delete cascade,
 session_id uuid not null,alias text not null,job_id uuid references private.repository_jobs(id),
 created_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null default clock_timestamp()+interval '5 minutes'
);
create index repository_actor_tickets on private.repository_tickets(actor,alias,created_at desc);
create table private.repository_budget (
 singleton boolean primary key default true check(singleton),window_start timestamptz not null default clock_timestamp(),attempts integer not null default 0,
 remaining integer,reset_at timestamptz,blocked_until timestamptz,failures integer not null default 0,
 active_job uuid,lease_until timestamptz,bootstrap_used boolean not null default false
);
insert into private.repository_budget(singleton) values(true);
alter table private.repository_cache enable row level security;
alter table private.repository_aliases enable row level security;
alter table private.repository_accounts enable row level security;
alter table private.repository_jobs enable row level security;
alter table private.repository_tickets enable row level security;
alter table private.repository_budget enable row level security;
revoke all on private.repository_cache,private.repository_aliases,private.repository_accounts,private.repository_jobs,private.repository_tickets,private.repository_budget from public,anon,authenticated,service_role;
create function private.require_repository_server() returns void language plpgsql set search_path='' as $$
begin if auth.role() is distinct from 'service_role' then raise exception using errcode='42501',message='Trusted repository server required.';end if;end;$$;
create function private.repository_actor_active(actor uuid,session_id uuid) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from private.accounts a join public.profiles p on p.github_id=a.github_id
  join auth.sessions s on s.user_id=a.auth_user_id where a.auth_user_id=actor and a.status='active' and s.id=session_id
  and (s.not_after is null or s.not_after>now()) and private.profile_visible(p.github_id,p.github_username));
$$;
create function public.admit_repository(input jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare actor_id uuid;url text;ticket uuid;account private.repository_accounts%rowtype;
begin
 actor_id:=private.require_active_member();
 if jsonb_typeof(input) is distinct from 'object' or (select count(*) from jsonb_object_keys(input))<>1 or jsonb_typeof(input->'url') is distinct from 'string' then
  raise exception using errcode='22023',message='Invalid repository request.';end if;
 url:=private.project_url(input->>'url',true);if url='' then raise exception using errcode='22023',message='A repository is required.';end if;
 insert into private.repository_accounts(actor) values(actor_id) on conflict do nothing;
 select * into account from private.repository_accounts where actor=actor_id for update;
 if account.window_start<=clock_timestamp()-interval '1 hour' then account.window_start:=clock_timestamp();account.admissions:=0;account.attempts:=0;end if;
 if account.admissions>=4 or account.attempts>=4 or account.last_admitted>clock_timestamp()-interval '30 seconds' then
  raise exception using errcode='54000',message='Repository account budget exhausted.';end if;
 update private.repository_accounts set window_start=account.window_start,admissions=account.admissions+1,attempts=account.attempts,last_admitted=clock_timestamp() where actor=actor_id;
 delete from private.repository_tickets where actor=actor_id and expires_at<clock_timestamp();
 insert into private.repository_tickets(actor,session_id,alias,expires_at) values(actor_id,(auth.jwt()->>'session_id')::uuid,url,least(clock_timestamp()+interval '5 minutes',to_timestamp((auth.jwt()->>'exp')::double precision))) returning id into ticket;
 return ticket;
end;$$;
grant execute on function public.admit_repository(jsonb) to authenticated;

create function private.repository_result(job private.repository_jobs) returns jsonb language plpgsql set search_path='' as $$
declare cached private.repository_cache%rowtype;outcome text:=coalesce(job.outcome,'unavailable');
begin
 select * into cached from private.repository_cache where repository_id=job.repository_id;
 if cached.suppressed or exists(select 1 from private.repository_aliases where alias=job.alias and status<>'verified') then
  outcome:=case when cached.last_error='identity_mismatch' then 'identity_mismatch' else 'inaccessible' end;
 elsif outcome='verified' and (cached.snapshot is null or cached.last_error is not null) then outcome:='unavailable';end if;
 return jsonb_build_object('status',outcome,'snapshot',case when not coalesce(cached.suppressed,true) then cached.snapshot else null end,
  'checkedAt',case when not coalesce(cached.suppressed,true) then cached.checked_at else null end);
end;$$;

create function public.claim_repository(ticket_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare ticket private.repository_tickets%rowtype;job private.repository_jobs%rowtype;budget private.repository_budget%rowtype;
 alias_row private.repository_aliases%rowtype;cached private.repository_cache%rowtype;work_key text;
begin
 perform private.require_repository_server();
 select * into budget from private.repository_budget where singleton for update;
 select * into ticket from private.repository_tickets where id=ticket_id for update;
 if ticket.id is null or ticket.expires_at<=clock_timestamp() or not private.repository_actor_active(ticket.actor,ticket.session_id) then
  raise exception using errcode='42501',message='Repository request denied.';end if;
 delete from private.repository_tickets where expires_at<clock_timestamp();
 delete from private.repository_jobs j where j.created_at<clock_timestamp()-interval '10 minutes' and not exists(select 1 from private.repository_tickets t where t.job_id=j.id);
 if ticket.job_id is not null then
  select * into job from private.repository_jobs where id=ticket.job_id;
  if job.status='done' then return jsonb_build_object('kind','done','result',private.repository_result(job));end if;
  if job.expires_at>clock_timestamp() then return jsonb_build_object('kind','wait');end if;
  return jsonb_build_object('kind','done','result',jsonb_build_object('status','unavailable','snapshot',null,'checkedAt',null));
 end if;
 select * into alias_row from private.repository_aliases where alias=ticket.alias;
 if alias_row.status='identity_mismatch' then return jsonb_build_object('kind','done','result',jsonb_build_object('status','identity_mismatch','snapshot',null,'checkedAt',null));end if;
 select * into cached from private.repository_cache where repository_id=alias_row.repository_id;
 work_key:=coalesce(alias_row.repository_id,ticket.alias);
 update private.repository_jobs set status='done',outcome='unavailable' where status='running' and expires_at<=clock_timestamp();
 select * into job from private.repository_jobs where key=work_key and status='running';
 if job.id is not null then
  update private.repository_tickets set job_id=job.id where id=ticket_id;return jsonb_build_object('kind','wait');
 end if;
 if alias_row.status='verified' and not cached.suppressed and cached.last_error is null and cached.checked_at>clock_timestamp()-interval '5 minutes'
  and alias_row.checked_at>clock_timestamp()-interval '5 minutes' then
  insert into private.repository_jobs(key,alias,actor,status,outcome,repository_id) values(work_key,ticket.alias,ticket.actor,'done','verified',cached.repository_id) returning * into job;
  update private.repository_tickets set job_id=job.id where id=ticket_id;
  return jsonb_build_object('kind','done','result',private.repository_result(job));
 end if;
 if budget.lease_until>clock_timestamp() or budget.blocked_until>clock_timestamp() then
  return jsonb_build_object('kind','done','result',jsonb_build_object('status','rate_limited','snapshot',null,'checkedAt',null));end if;
 insert into private.repository_jobs(key,alias,expected_id,actor,etag,resource_path)
  values(work_key,ticket.alias,alias_row.repository_id,ticket.actor,case when not coalesce(cached.suppressed,true) then cached.etag end,cached.resource_path) returning * into job;
 update private.repository_tickets set job_id=job.id where id=ticket_id;
 update private.repository_budget set active_job=job.id,lease_until=job.expires_at where singleton;
 return jsonb_build_object('kind','run','jobId',job.id,'alias',ticket.alias,'expectedId',job.expected_id,'etag',job.etag,'resourcePath',job.resource_path,
  'snapshot',case when not coalesce(cached.suppressed,true) then cached.snapshot end);
end;$$;
grant execute on function public.claim_repository(uuid) to service_role;

create function public.reserve_repository_attempt(job_id uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare budget private.repository_budget%rowtype;job private.repository_jobs%rowtype;account private.repository_accounts%rowtype;
begin
 perform private.require_repository_server();
 select * into budget from private.repository_budget where singleton for update;
 select * into job from private.repository_jobs where id=job_id for update;
 if job.id is null or budget.active_job is distinct from job.id or budget.lease_until<=clock_timestamp() or job.status<>'running' or job.attempts>=3 then return false;end if;
 if not exists(select 1 from private.repository_tickets t where t.job_id=job.id and t.actor=job.actor and t.expires_at>clock_timestamp() and private.repository_actor_active(t.actor,t.session_id)) then return false;end if;
 select * into account from private.repository_accounts where actor=job.actor for update;
 if budget.window_start<=clock_timestamp()-interval '1 hour' then budget.window_start:=clock_timestamp();budget.attempts:=0;end if;
 if budget.reset_at<=clock_timestamp() then budget.remaining:=null;budget.reset_at:=null;budget.bootstrap_used:=false;end if;
 if budget.blocked_until>clock_timestamp() or budget.attempts>=40 or account.attempts>=4
  or (budget.remaining is not null and budget.remaining<=0) or (budget.remaining is null and budget.bootstrap_used) then return false;end if;
 update private.repository_budget set window_start=budget.window_start,attempts=budget.attempts+1,remaining=case when budget.remaining is not null then budget.remaining-1 end,
  reset_at=coalesce(budget.reset_at,clock_timestamp()+interval '1 hour'),bootstrap_used=true where singleton;
 update private.repository_accounts set attempts=attempts+1 where actor=job.actor;
 update private.repository_cache set last_attempt_at=clock_timestamp() where repository_id=job.expected_id;
 update private.repository_jobs set attempts=attempts+1 where id=job.id;return true;
end;$$;
grant execute on function public.reserve_repository_attempt(uuid) to service_role;

create function public.observe_repository_quota(job_id uuid,observation jsonb) returns void language plpgsql security definer set search_path='' as $$
declare budget private.repository_budget%rowtype;remaining_count integer;reset_time timestamptz;retry_time timestamptz;limited boolean;
begin
 perform private.require_repository_server();
 select * into budget from private.repository_budget where singleton for update;
 if budget.active_job is distinct from job_id or budget.lease_until<=clock_timestamp() then raise exception using errcode='42501',message='Expired repository lease.';end if;
 if jsonb_typeof(observation) is distinct from 'object' or (select count(*) from jsonb_object_keys(observation))<>4
  or not(observation ?& array['remaining','resetAt','retryAt','limited']) or jsonb_typeof(observation->'limited')<>'boolean' then raise exception using errcode='22023',message='Invalid quota observation.';end if;
 update private.repository_jobs set observed=true where id=job_id;
 limited:=(observation->>'limited')::boolean;
 if observation->>'remaining' is not null and (jsonb_typeof(observation->'remaining')<>'number' or (observation->>'remaining') !~ '^[0-9]+$' or (observation->>'remaining')::numeric>2147483647) then raise exception using errcode='22023',message='Invalid remaining quota.';end if;
 remaining_count:=(observation->>'remaining')::integer;
 reset_time:=(observation->>'resetAt')::timestamptz;retry_time:=(observation->>'retryAt')::timestamptz;
 if remaining_count is null or reset_time is null or reset_time<=clock_timestamp() or reset_time>clock_timestamp()+interval '1 day' then
  remaining_count:=0;reset_time:=clock_timestamp()+interval '1 hour';retry_time:=greatest(retry_time,reset_time);
 end if;
 if limited then budget.failures:=least(budget.failures+1,7);retry_time:=greatest(retry_time,clock_timestamp()+make_interval(secs=>60*power(2,budget.failures-1)::integer));
 else budget.failures:=0;end if;
 if remaining_count=0 then retry_time:=greatest(retry_time,reset_time);end if;
 update private.repository_budget set remaining=least(coalesce(budget.remaining,remaining_count),remaining_count),reset_at=case when budget.remaining is null then reset_time else greatest(budget.reset_at,reset_time) end,
  blocked_until=greatest(budget.blocked_until,retry_time),failures=budget.failures where singleton;
end;$$;
grant execute on function public.observe_repository_quota(uuid,jsonb) to service_role;

create function private.repository_snapshot_valid(value jsonb) returns boolean language plpgsql immutable set search_path='' as $$
begin
 if jsonb_typeof(value) is distinct from 'object' or (select count(*) from jsonb_object_keys(value))<>9
  or not(value ?& array['repositoryId','canonicalUrl','fullName','description','language','stars','pushedAt','fork','archived'])
  or coalesce(value->>'repositoryId','') !~ '^[1-9][0-9]{0,15}$' or (value->>'repositoryId')::numeric>9007199254740991
  or jsonb_typeof(value->'repositoryId')<>'string' or jsonb_typeof(value->'canonicalUrl')<>'string' or jsonb_typeof(value->'fullName')<>'string'
  or value->>'canonicalUrl' is distinct from 'https://github.com/'||(value->>'fullName')
  or private.project_url(value->>'canonicalUrl',true) is distinct from lower(value->>'canonicalUrl')
  or jsonb_typeof(value->'fork')<>'boolean' or jsonb_typeof(value->'archived')<>'boolean'
  or jsonb_typeof(value->'stars')<>'number' or (value->>'stars') !~ '^[0-9]+$' or (value->>'stars')::numeric>9007199254740991 then return false;end if;
 if jsonb_typeof(value->'description') not in ('string','null') or char_length(value->>'description')>4000
  or jsonb_typeof(value->'language') not in ('string','null') or char_length(value->>'language')>100
  or jsonb_typeof(value->'pushedAt') not in ('string','null') then return false;end if;
 if value->>'pushedAt' is not null and (char_length(value->>'pushedAt')>64 or value->>'pushedAt' !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$' or not pg_input_is_valid(value->>'pushedAt','timestamp with time zone')) then return false;end if;
 return true;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then return false;
end;$$;

create function public.finish_repository(job_id uuid,result jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare budget private.repository_budget%rowtype;job private.repository_jobs%rowtype;cached private.repository_cache%rowtype;
 snapshot jsonb;status_value text;repo_id text;canonical text;etag_value text;path text;conflicting text;
begin
 perform private.require_repository_server();
 select * into budget from private.repository_budget where singleton for update;
 select * into job from private.repository_jobs where id=job_id for update;
 if job.id is null or budget.active_job is distinct from job.id or budget.lease_until<=clock_timestamp() or job.status<>'running' then raise exception using errcode='42501',message='Expired repository lease.';end if;
 if not exists(select 1 from private.repository_tickets t where t.job_id=job.id and t.actor=job.actor and t.expires_at>clock_timestamp() and private.repository_actor_active(t.actor,t.session_id)) then raise exception using errcode='42501',message='Repository actor was revoked.';end if;
 if jsonb_typeof(result) is distinct from 'object' or (select count(*) from jsonb_object_keys(result))<>4 or not(result ?& array['status','snapshot','etag','resourcePath']) then raise exception using errcode='22023',message='Invalid repository result.';end if;
 status_value:=result->>'status';snapshot:=nullif(result->'snapshot','null'::jsonb);etag_value:=result->>'etag';path:=result->>'resourcePath';
 if status_value is null or status_value not in ('verified','not_modified','inaccessible','identity_mismatch','rate_limited','unavailable','malformed')
  or (etag_value is not null and (char_length(etag_value)>200 or etag_value !~ '^(W/)?"[!-~]+"$'))
  or path is null or not(path ~ '^/repos/[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$' or path ~ '^/repositories/[1-9][0-9]{0,15}$') then
  raise exception using errcode='22023',message='Invalid repository result.';end if;
 select * into cached from private.repository_cache where repository_id=job.expected_id for update;
 if status_value='verified' then
  if job.attempts=0 or not job.observed or not private.repository_snapshot_valid(snapshot) then raise exception using errcode='22023',message='Invalid public repository snapshot.';end if;
  repo_id:=snapshot->>'repositoryId';canonical:=private.project_url(snapshot->>'canonicalUrl',true);
  if (path like '/repos/%' and private.project_url('https://github.com/'||substr(path,8),true)<>canonical) or (path like '/repositories/%' and path<>'/repositories/'||repo_id) then raise exception using errcode='22023',message='Repository response does not match final resource.';end if;
  select repository_id into conflicting from private.repository_aliases where alias=canonical and repository_id<>repo_id;
  if (job.expected_id is not null and repo_id<>job.expected_id) or conflicting is not null then status_value:='identity_mismatch';end if;
 elsif snapshot is not null then raise exception using errcode='22023',message='Unexpected snapshot.';
 end if;
 if status_value='not_modified' then
  if job.attempts=0 or not job.observed or cached.repository_id is null or cached.suppressed or cached.snapshot is null or job.etag is null or job.etag is distinct from etag_value
   or cached.etag is distinct from job.etag or cached.resource_path is distinct from path or job.resource_path is distinct from path then
   raise exception using errcode='22023',message='Invalid conditional repository result.';end if;
  repo_id:=cached.repository_id;snapshot:=cached.snapshot;canonical:=private.project_url(snapshot->>'canonicalUrl',true);status_value:='verified';
 end if;
 if status_value='verified' and ((not exists(select 1 from private.repository_cache where repository_id=repo_id) and (select count(*) from private.repository_cache)>=2000)
  or (select count(*) from private.repository_aliases)+(select count(*) from (values(job.alias),(canonical)) v(alias) where not exists(select 1 from private.repository_aliases a where a.alias=v.alias))>8000) then status_value:='rate_limited';end if;
 if status_value='verified' then
  insert into private.repository_cache(repository_id,snapshot,etag,resource_path,checked_at,last_attempt_at) values(repo_id,snapshot,etag_value,path,clock_timestamp(),clock_timestamp())
   on conflict(repository_id) do update set snapshot=excluded.snapshot,etag=excluded.etag,resource_path=excluded.resource_path,checked_at=excluded.checked_at,last_attempt_at=excluded.last_attempt_at,last_error=null,suppressed=false;
  insert into private.repository_aliases(alias,repository_id,checked_at,status) values(job.alias,repo_id,clock_timestamp(),'verified')
   on conflict(alias) do update set repository_id=excluded.repository_id,checked_at=excluded.checked_at,status='verified';
  insert into private.repository_aliases(alias,repository_id,checked_at,status) values(canonical,repo_id,clock_timestamp(),'verified')
   on conflict(alias) do update set checked_at=excluded.checked_at,status='verified';
 else
  repo_id:=coalesce(job.expected_id,conflicting);
  if repo_id is not null then
   update private.repository_cache set last_attempt_at=clock_timestamp(),last_error=status_value,
    suppressed=case when status_value in ('inaccessible','identity_mismatch') then true else suppressed end,
    snapshot=case when status_value in ('inaccessible','identity_mismatch') then null else repository_cache.snapshot end,
    etag=case when status_value in ('inaccessible','identity_mismatch') then null else etag end where repository_id in (repo_id,conflicting);
   if status_value in ('inaccessible','identity_mismatch') then update private.repository_aliases set status=status_value where repository_id in (repo_id,conflicting);end if;
  end if;
 end if;
 update private.repository_jobs set status='done',outcome=status_value,repository_id=repo_id where id=job.id returning * into job;
 update private.repository_budget set active_job=null,lease_until=null,blocked_until=case when status_value in ('unavailable','malformed') then greatest(blocked_until,clock_timestamp()+interval '60 seconds') else blocked_until end where singleton;
 return private.repository_result(job);
end;$$;
grant execute on function public.finish_repository(uuid,jsonb) to service_role;

create or replace function private.verify_project_repository(input_url text,expected_repository_id text)
returns table(repository_id text,canonical_url text,checked_at timestamptz) language plpgsql set search_path='' as $$
declare actor_id uuid:=private.require_active_member();
begin
 if input_url is null or input_url='' or private.project_url(input_url,true)<>input_url then raise exception using errcode='55000',message='Repository verification is unavailable. Keep this project as a draft.';end if;
 return query select c.repository_id,input_url,c.checked_at from private.repository_cache c join private.repository_aliases a on a.repository_id=c.repository_id
 where a.alias=input_url and a.status='verified' and not c.suppressed and c.last_error is null and c.snapshot is not null
  and c.checked_at>clock_timestamp()-interval '5 minutes' and a.checked_at>clock_timestamp()-interval '5 minutes'
  and (expected_repository_id is null or c.repository_id=expected_repository_id)
  and exists(select 1 from private.repository_tickets t join private.repository_jobs j on j.id=t.job_id where t.actor=actor_id and t.session_id=(auth.jwt()->>'session_id')::uuid
   and t.alias=input_url and t.expires_at>clock_timestamp() and j.status='done' and j.outcome='verified' and j.repository_id=c.repository_id);
 if not found then raise exception using errcode='55000',message='Repository verification is unavailable. Keep this project as a draft.';end if;
end;$$;
commit;
