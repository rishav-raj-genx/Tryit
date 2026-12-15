-- Recovery: stop refresh/publication and forward-fix. Preserve project identity, receipts and review restrictions.
begin;
alter table private.projects add column repository_review_required boolean not null default false;
alter table private.projects add column repository_refresh_requested_at timestamptz;
alter table private.repository_tickets add column project_id uuid references private.projects(id) on delete cascade;
alter table private.repository_tickets add column project_revision integer;
alter table private.repository_tickets add column purpose text check(purpose in ('publish','change','refresh'));
alter table private.repository_tickets add column expected_repository_id text;
create index repository_ticket_project on private.repository_tickets(project_id,project_revision,actor);

create function private.repository_ticket_current(ticket private.repository_tickets) returns boolean language sql stable set search_path='' as $$
 select private.repository_actor_active(ticket.actor,ticket.session_id) and (ticket.project_id is null or exists(
  select 1 from private.projects p where p.id=ticket.project_id and p.revision=ticket.project_revision and p.state<>'deleted' and p.visibility='visible'
   and p.repository_id is not distinct from ticket.expected_repository_id
   and ((ticket.purpose in ('publish','change') and p.owner_id=ticket.actor) or (ticket.purpose='refresh' and exists(select 1 from public.project_listings v where v.project_id=p.id)))));
$$;
create function private.repository_identity_review() returns trigger language plpgsql set search_path='' as $$
begin
 if new.last_error='identity_mismatch' then update private.projects set repository_review_required=true where repository_id=new.repository_id;end if;
 return new;
end;$$;
create trigger repository_identity_review after update on private.repository_cache for each row execute function private.repository_identity_review();

create function private.project_repository_safe(p private.projects) returns boolean language sql stable security definer set search_path='' as $$
 select not p.repository_review_required and not exists(select 1 from private.repository_cache c where c.repository_id=p.repository_id and c.suppressed)
  and not exists(select 1 from private.repository_aliases a where a.alias=p.repository_url and p.repository_id is not null and (a.repository_id<>p.repository_id or a.status='identity_mismatch'));
$$;
grant execute on function private.project_repository_safe(private.projects) to anon,authenticated;
create or replace view public.project_listings with(security_barrier=true) as
 select p.id as project_id,p.title,p.tagline,p.description,p.tags,p.live_url,
 case when private.project_repository_safe(p) then p.repository_url else '' end as repository_url,p.first_published_at,
 u.github_id as maker_github_id,u.github_username as maker_github_username,u.display_name as maker_display_name
 from private.projects p join public.profiles u on u.github_id=p.maker_github_id
 where p.state='published' and p.visibility='visible' and private.profile_visible(u.github_id,u.github_username);

create function public.get_project_repository(project_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare p private.projects%rowtype;c private.repository_cache%rowtype;next_check timestamptz;state text;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 select * into p from private.projects where id=project_id;
 if p.id is null or p.state='deleted' or (not exists(select 1 from public.project_listings v where v.project_id=p.id)
  and not(p.owner_id=auth.uid() and private.repository_actor_active(auth.uid(),(auth.jwt()->>'session_id')::uuid))) then return null;end if;
 select * into c from private.repository_cache where repository_id=p.repository_id;
 next_check:=greatest(c.checked_at,c.last_attempt_at,p.repository_refresh_requested_at)+interval '24 hours';
 state:=case when p.repository_review_required or c.last_error='identity_mismatch' then 'identity_mismatch'
  when not private.project_repository_safe(p) or c.suppressed then 'inaccessible'
  when c.snapshot is null then 'unavailable'
  when c.last_error is not null or c.checked_at<=now()-interval '24 hours' then 'stale' else 'verified' end;
 return jsonb_build_object('status',state,'snapshot',case when state in ('verified','stale') then c.snapshot else null end,
  'checkedAt',case when state in ('verified','stale') then c.checked_at else null end,'nextRefreshAt',next_check,
  'refreshPending',state<>'identity_mismatch' and exists(select 1 from private.repository_tickets r left join private.repository_jobs j on j.id=r.job_id
   where r.project_id=p.id and r.purpose='refresh' and r.expected_repository_id=p.repository_id and r.expires_at>clock_timestamp()
    and r.created_at>clock_timestamp()-interval '15 seconds' and (r.job_id is null or (j.status='running' and j.expires_at>clock_timestamp()))),
  'refreshAllowed',p.repository_id is not null and p.state='published' and p.visibility='visible' and state<>'identity_mismatch' and (next_check is null or next_check<=now()));
end;$$;
grant execute on function public.get_project_repository(uuid) to anon,authenticated;

create function public.admit_project_repository(input jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=private.require_active_member();p private.projects%rowtype;c private.repository_cache%rowtype;t private.repository_tickets%rowtype;
 operation text;url text;ticket_id uuid;next_check timestamptz;
begin
 if jsonb_typeof(input) is distinct from 'object' or coalesce(input->>'projectId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='Invalid project repository request.';end if;
 operation:=input->>'purpose';
 if operation is null or operation not in ('publish','change','refresh') or not(input ?& array['projectId','purpose'])
  or (operation='refresh' and (select count(*) from jsonb_object_keys(input))<>2)
  or (operation='publish' and ((select count(*) from jsonb_object_keys(input))<>3 or not(input ? 'expectedRevision')))
  or (operation='change' and ((select count(*) from jsonb_object_keys(input))<>4 or not(input ?& array['expectedRevision','url']))) then raise exception using errcode='22023',message='Invalid project repository request.';end if;
 select * into p from private.projects where id=(input->>'projectId')::uuid for update;
 if p.id is null or p.state='deleted' or p.visibility<>'visible' or (operation<>'refresh' and p.owner_id<>actor_id)
  or (operation='refresh' and not exists(select 1 from public.project_listings v where v.project_id=p.id)) then raise exception using errcode='42501',message='This project is unavailable.';end if;
 if p.repository_review_required then raise exception using errcode='P0409',message='Repository identity requires review.';end if;
 if operation='publish' and p.state='published' then raise exception using errcode='22023',message='This project is already published.';end if;
 if operation<>'refresh' and (jsonb_typeof(input->'expectedRevision') is distinct from 'number' or (input->>'expectedRevision') !~ '^[0-9]+$' or (input->>'expectedRevision')::numeric<>p.revision) then raise exception using errcode='40001',message='A newer project revision exists.';end if;
 if operation='change' and (p.first_published_at is null or jsonb_typeof(input->'url') is distinct from 'string') then raise exception using errcode='22023',message='Invalid changed repository.';end if;
 url:=private.project_url(case when operation='change' then input->>'url' else p.repository_url end,true);
 if operation='change' and url=p.repository_url then raise exception using errcode='22023',message='Repository URL is unchanged.';end if;
 if url='' then raise exception using errcode='22023',message='A repository is required.';end if;
 select * into c from private.repository_cache where repository_id=p.repository_id;
 if operation='refresh' then
  next_check:=greatest(c.checked_at,c.last_attempt_at,p.repository_refresh_requested_at)+interval '24 hours';
  if p.repository_id is null or next_check>clock_timestamp() then return null;end if;
 end if;
 select * into t from private.repository_tickets r where r.actor=actor_id and r.session_id=(auth.jwt()->>'session_id')::uuid
  and r.project_id=p.id and r.project_revision=p.revision and r.purpose=operation and r.alias=url and r.expires_at>clock_timestamp()
  and (r.created_at>clock_timestamp()-interval '15 seconds' or exists(select 1 from private.repository_jobs j join private.repository_cache k on k.repository_id=j.repository_id
   where j.id=r.job_id and j.status='done' and j.outcome='verified' and not k.suppressed and k.last_error is null and k.checked_at>clock_timestamp()-interval '5 minutes'))
 order by r.created_at desc limit 1;
 if t.id is not null then return t.id;end if;
 select k.* into c from private.repository_cache k join private.repository_aliases a on a.repository_id=k.repository_id
  where a.alias=url and a.status='verified' and not k.suppressed and k.last_error is null and k.checked_at>clock_timestamp()-interval '5 minutes' and a.checked_at>clock_timestamp()-interval '5 minutes';
 if operation<>'refresh' and c.repository_id is not null then
  insert into private.repository_tickets(actor,session_id,alias,expires_at) values(actor_id,(auth.jwt()->>'session_id')::uuid,url,least(clock_timestamp()+interval '5 minutes',to_timestamp((auth.jwt()->>'exp')::double precision))) returning id into ticket_id;
 else ticket_id:=public.admit_repository(jsonb_build_object('url',url));end if;
 update private.repository_tickets set project_id=p.id,project_revision=p.revision,purpose=operation,expected_repository_id=p.repository_id where id=ticket_id;
 if operation='refresh' then update private.projects set repository_refresh_requested_at=clock_timestamp() where id=p.id;end if;
 return ticket_id;
end;$$;
grant execute on function public.admit_project_repository(jsonb) to authenticated;

create function public.complete_project_repository(ticket_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare t private.repository_tickets%rowtype;j private.repository_jobs%rowtype;
begin
 perform private.require_repository_server();select * into t from private.repository_tickets where id=ticket_id;
 if t.id is null or t.project_id is null or t.expires_at<=clock_timestamp() or not private.repository_ticket_current(t) then raise exception using errcode='40001',message='The project or session changed during verification.';end if;
 if exists(select 1 from private.projects where id=t.project_id and repository_review_required) then return jsonb_build_object('status','identity_mismatch','snapshot',null,'checkedAt',null);end if;
 select * into j from private.repository_jobs where id=t.job_id;
 if j.status is distinct from 'done' then raise exception using errcode='55000',message='Repository verification is unavailable.';end if;
 return private.repository_result(j);
end;$$;
grant execute on function public.complete_project_repository(uuid) to service_role;

create function private.verify_project_repository(input_url text,expected_repository_id text,project uuid,revision integer)
returns table(repository_id text,canonical_url text,checked_at timestamptz) language plpgsql set search_path='' as $$
declare actor_id uuid:=private.require_active_member();
begin
 if exists(select 1 from private.projects p where p.id=project and p.repository_review_required) then raise exception using errcode='P0409',message='Repository identity requires review.';end if;
 return query select c.repository_id,input_url,c.checked_at from private.repository_cache c join private.repository_aliases a on a.repository_id=c.repository_id
 where a.alias=input_url and input_url=private.project_url(input_url,true) and a.status='verified' and not c.suppressed and c.last_error is null and c.snapshot is not null
  and c.checked_at>clock_timestamp()-interval '5 minutes' and a.checked_at>clock_timestamp()-interval '5 minutes' and (expected_repository_id is null or c.repository_id=expected_repository_id)
  and exists(select 1 from private.repository_tickets t join private.repository_jobs j on j.id=t.job_id where t.actor=actor_id and t.session_id=(auth.jwt()->>'session_id')::uuid
   and t.project_id=project and t.project_revision=revision and t.purpose in ('publish','change') and t.expected_repository_id is not distinct from $2
   and t.alias=input_url and t.expires_at>clock_timestamp() and private.repository_ticket_current(t) and j.status='done' and j.outcome='verified' and j.repository_id=c.repository_id);
 if not found then raise exception using errcode='55000',message='Repository verification is unavailable. Keep this project as a draft.';end if;
end;$$;

do $migration$
declare definition text;
begin
 definition:=pg_get_functiondef('public.mutate_project(jsonb)'::regprocedure);
 if position('private.verify_project_repository(p.repository_url,p.repository_id)' in definition)=0 then raise exception 'Unexpected project verification boundary.';end if;
 definition:=replace(definition,'private.verify_project_repository(p.repository_url,p.repository_id)','private.verify_project_repository(p.repository_url,p.repository_id,p.id,p.revision)');
 definition:=replace(definition,'private.verify_project_repository(fields->>''repositoryUrl'',p.repository_id)','private.verify_project_repository(fields->>''repositoryUrl'',p.repository_id,p.id,p.revision)');execute definition;
 definition:=pg_get_functiondef('public.claim_repository(uuid)'::regprocedure);
 definition:=replace(definition,'private.repository_actor_active(ticket.actor,ticket.session_id)','private.repository_ticket_current(ticket)');
 definition:=replace(definition,'work_key:=coalesce(alias_row.repository_id,ticket.alias);',
 'if ticket.expected_repository_id is not null and alias_row.repository_id is not null and ticket.expected_repository_id<>alias_row.repository_id then
  update private.projects set repository_review_required=true where id=ticket.project_id;
  return jsonb_build_object(''kind'',''done'',''result'',jsonb_build_object(''status'',''identity_mismatch'',''snapshot'',null,''checkedAt'',null));end if;
 work_key:=coalesce(alias_row.repository_id,ticket.alias);');
 definition:=replace(definition,'work_key:=coalesce(alias_row.repository_id,ticket.alias);','work_key:=coalesce(ticket.expected_repository_id,alias_row.repository_id,ticket.alias);');
 definition:=replace(definition,'values(work_key,ticket.alias,alias_row.repository_id,ticket.actor,','values(work_key,ticket.alias,coalesce(ticket.expected_repository_id,alias_row.repository_id),ticket.actor,');execute definition;
 definition:=pg_get_functiondef('public.reserve_repository_attempt(uuid)'::regprocedure);
 execute replace(definition,'private.repository_actor_active(t.actor,t.session_id)','private.repository_ticket_current(t)');
 -- Cache facts are shared; a stale project receipt must not discard a trusted privacy denial.
 definition:=pg_get_functiondef('public.observe_repository_quota(uuid,jsonb)'::regprocedure);
 execute replace(definition,'if budget.active_job is distinct from job_id or budget.lease_until<=clock_timestamp() then',
  'if job_id is null or budget.active_job is null or budget.active_job is distinct from job_id or budget.lease_until is null or budget.lease_until<=clock_timestamp() then');
 definition:=pg_get_functiondef('public.finish_repository(uuid,jsonb)'::regprocedure);
 execute replace(definition,'and private.repository_actor_active(t.actor,t.session_id)) then raise exception',
 'and private.repository_actor_active(t.actor,t.session_id)) and coalesce(result->>''status'','''') not in (''inaccessible'',''identity_mismatch'') then raise exception');
end;$migration$;
commit;
