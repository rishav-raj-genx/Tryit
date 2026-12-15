-- Recovery: restrict comment writes and forward-fix; retain tombstones, stable mention bindings and privacy cleanup.
begin;
create table private.comments (
 id uuid primary key,
 project_id uuid not null references private.projects(id),
 author_id uuid references private.accounts(auth_user_id),
 parent_id uuid,
 body text not null check(char_length(body)<=2000),
 state text not null default 'visible' check(state in ('visible','deleted')),
 visibility text not null default 'visible' check(visibility in ('visible','hidden','removed')),
 revision integer not null default 0 check(revision>=0),
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 unique(id,project_id),
 foreign key(parent_id,project_id) references private.comments(id,project_id),
 check(parent_id is distinct from id),
 check((state='deleted' and body='') or (state='visible' and author_id is not null and char_length(body)>=1))
);
create index comments_project_thread on private.comments(project_id,parent_id,created_at desc,id desc);
create index comments_author on private.comments(author_id,project_id);
create table private.comment_events (
 id uuid primary key default gen_random_uuid(),
 comment_id uuid not null references private.comments(id),
 project_id uuid not null references private.projects(id),
 actor_id uuid references private.accounts(auth_user_id),
 kind text not null check(kind in ('created','edited','deleted')),
 created_at timestamptz not null default clock_timestamp()
);
create index comment_events_actor on private.comment_events(actor_id,created_at);
create table private.comment_requests (
 actor_id uuid not null references private.accounts(auth_user_id),
 request_id uuid not null,
 project_id uuid not null references private.projects(id),
 comment_id uuid not null references private.comments(id),
 event_id uuid references private.comment_events(id),
 input_hash bytea not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(actor_id,request_id)
);
create index comment_requests_actor on private.comment_requests(actor_id,created_at);
create table private.comment_mentions (
 comment_id uuid not null references private.comments(id),
 username text not null check(username=lower(username) and username ~ '^[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?$'),
 recipient_id uuid references private.accounts(auth_user_id),
 active boolean not null default true,
 primary key(comment_id,username)
);
create index comment_mentions_recipient on private.comment_mentions(recipient_id,comment_id);
create table private.comment_event_mentions (
 event_id uuid not null references private.comment_events(id),
 recipient_id uuid not null references private.accounts(auth_user_id),
 primary key(event_id,recipient_id)
);
create index comment_event_mentions_recipient on private.comment_event_mentions(recipient_id,event_id);
alter table private.comments enable row level security;
alter table private.comment_events enable row level security;
alter table private.comment_requests enable row level security;
alter table private.comment_mentions enable row level security;
alter table private.comment_event_mentions enable row level security;
revoke all on private.comments,private.comment_events,private.comment_requests,private.comment_mentions,private.comment_event_mentions from public,anon,authenticated,service_role;

create function private.comment_structure() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' and (new.id<>old.id or new.project_id<>old.project_id or new.parent_id is distinct from old.parent_id or new.created_at<>old.created_at
  or (new.author_id is distinct from old.author_id and not(new.author_id is null and new.state='deleted' and new.body=''))) then
  raise exception using errcode='22023',message='Feedback ownership and thread identity are immutable.';end if;
 if new.parent_id is not null and not exists(select 1 from private.comments p where p.id=new.parent_id and p.project_id=new.project_id and p.parent_id is null) then
  raise exception using errcode='22023',message='Replies require a root on the same project.';end if;
 return new;
end;$$;
create trigger comment_structure before insert or update on private.comments for each row execute function private.comment_structure();
create function private.stable_comment_mention() returns trigger language plpgsql set search_path='' as $$
begin
 if new.comment_id<>old.comment_id or new.username<>old.username or (new.recipient_id is distinct from old.recipient_id and new.recipient_id is not null) then
  raise exception using errcode='22023',message='Stored mentions cannot transfer to another account.';end if;
 return new;
end;$$;
create trigger stable_comment_mention before update on private.comment_mentions for each row execute function private.stable_comment_mention();

create function private.comment_names(body text) returns text[] language sql immutable set search_path='' as $$
 select coalesce(array_agg(distinct lower(substring(cleaned from 2)) order by lower(substring(cleaned from 2))),'{}')
 from (select regexp_replace(word,'[,.!?;:)\]]+$','','g') as cleaned from regexp_split_to_table(body,'[[:space:]]+') word) tokens
 where cleaned ~ '^@[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$';
$$;
create function private.comment_visible(comment uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.comments c where c.id=comment and c.state='visible' and c.visibility='visible'
  and private.eligible_engagement_account(c.author_id)
  and exists(select 1 from public.project_listings p where p.project_id=c.project_id)
  and (c.parent_id is null or exists(select 1 from private.comments root where root.id=c.parent_id and root.project_id=c.project_id
   and root.parent_id is null and root.state='visible' and root.visibility='visible' and private.eligible_engagement_account(root.author_id))));
$$;
create function private.feedback_contributors(project uuid) returns bigint language sql stable security definer set search_path='' as $$
 select count(distinct c.author_id) from private.comments c join private.projects p on p.id=c.project_id
 where c.project_id=project and c.author_id<>p.owner_id and private.comment_visible(c.id);
$$;
create function private.comment_json(comment uuid,actor uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('commentId',c.id,'projectId',c.project_id,'parentId',c.parent_id,'body',c.body,'revision',c.revision,
 'createdAt',c.created_at,'updatedAt',c.updated_at,'canEdit',coalesce(c.author_id=actor,false),
 'author',jsonb_build_object('githubId',p.github_id,'githubUsername',p.github_username,'displayName',p.display_name))
 from private.comments c join private.accounts a on a.auth_user_id=c.author_id join public.profiles p on p.github_id=a.github_id
 where c.id=comment and private.comment_visible(c.id);
$$;
create function private.comment_result(comment uuid) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('commentId',c.id,'revision',c.revision,'state',c.state,'unresolvedNames',coalesce(
 (select jsonb_agg(m.username order by m.username) from private.comment_mentions m where m.comment_id=c.id and m.active and m.recipient_id is null),'[]'))
 from private.comments c where c.id=comment;
$$;

create function public.list_project_comments(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare project uuid;actor uuid;point jsonb;cursor_time timestamptz;cursor_id uuid;result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['projectId','cursor']) or (select count(*) from jsonb_object_keys(input))<>2
  or jsonb_typeof(input->'projectId') is distinct from 'string' or coalesce(input->>'projectId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
  raise exception using errcode='22023',message='Invalid feedback page.';end if;
 project:=(input->>'projectId')::uuid;point:=input->'cursor';
 if point is distinct from 'null'::jsonb then
  if jsonb_typeof(point) is distinct from 'object' or not(point ?& array['createdAt','id']) or (select count(*) from jsonb_object_keys(point))<>2
   or jsonb_typeof(point->'createdAt') is distinct from 'string' or coalesce(point->>'createdAt','') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$'
   or coalesce(point->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='Invalid feedback cursor.';end if;
  cursor_time:=(point->>'createdAt')::timestamptz;cursor_id:=(point->>'id')::uuid;
 end if;
 if auth.uid() is not null then actor:=private.require_active_member();end if;
 if not exists(select 1 from public.project_listings where project_id=project) then return null;end if;
 with candidates as(select c.* from private.comments c where c.project_id=project and c.parent_id is null and private.comment_visible(c.id)
  and (cursor_time is null or (c.created_at,c.id)<(cursor_time,cursor_id)) order by c.created_at desc,c.id desc limit 6),
 page as(select * from candidates order by created_at desc,id desc limit 5)
 select jsonb_build_object('projectId',project,'asOf',clock_timestamp(),'contributors',private.feedback_contributors(project),
  'roots',coalesce((select jsonb_agg(private.comment_json(p.id,actor)||jsonb_build_object('replies',coalesce(
   (select jsonb_agg(private.comment_json(r.id,actor) order by r.created_at,r.id) from private.comments r where r.parent_id=p.id and private.comment_visible(r.id)),'[]')) order by p.created_at desc,p.id desc) from page p),'[]'),
  'nextCursor',case when (select count(*) from candidates)>5 then (select jsonb_build_object('createdAt',created_at,'id',id) from page order by created_at,id limit 1) else null end) into result;
 return result;
end;$$;
grant execute on function public.list_project_comments(jsonb) to anon,authenticated;

create function public.mutate_comment(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;project uuid;comment uuid;request uuid;operation text;expected numeric;parent uuid;clean_body text;names text[];name text;recipient uuid;previous uuid[];event uuid;payload bytea;row private.comments%rowtype;receipt private.comment_requests%rowtype;effective boolean;binding private.comment_mentions%rowtype;maker_name text;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 operation:=input->>'action';
 if jsonb_typeof(input) is distinct from 'object' or operation is null or operation not in ('create','edit','delete')
  or not(input ?& array['action','projectId','commentId','requestId','expectedRevision'])
  or exists(select 1 from jsonb_object_keys(input) key where key not in ('action','projectId','commentId','requestId','expectedRevision')
   and not(key in ('body','makerUsername') and operation in ('create','edit')) and not(key='parentId' and operation='create'))
  or jsonb_typeof(input->'expectedRevision') is distinct from 'number' then raise exception using errcode='22023',message='Invalid feedback request.';end if;
 foreach name in array array['projectId','commentId','requestId'] loop
  if jsonb_typeof(input->name) is distinct from 'string' or coalesce(input->>name,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='Invalid feedback identity.';end if;
 end loop;
 expected:=(input->>'expectedRevision')::numeric;
 if expected<0 or expected>2147483646 or expected<>trunc(expected) or (operation='create' and expected<>0) then raise exception using errcode='22023',message='Invalid feedback revision.';end if;
 if operation='create' then
  if not(input ? 'parentId') or jsonb_typeof(input->'parentId') not in ('null','string') or (input->>'parentId' is not null and input->>'parentId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then raise exception using errcode='22023',message='Invalid feedback parent.';end if;
  parent:=(input->>'parentId')::uuid;
 end if;
 if operation in ('create','edit') then
  if jsonb_typeof(input->'body') is distinct from 'string' or not(input ? 'makerUsername') or jsonb_typeof(input->'makerUsername') not in ('null','string') then raise exception using errcode='22023',message='Invalid feedback text.';end if;
  clean_body:=btrim(replace(replace(input->>'body',E'\r\n',E'\n'),E'\r',E'\n'),E' \t\n');
  if char_length(clean_body) not between 1 and 2000 or regexp_replace(clean_body,E'[\n\t]','','g') ~ '[[:cntrl:]]' then raise exception using errcode='22023',message='Feedback must contain 1–2000 plain-text characters.';end if;
  names:=private.comment_names(clean_body);
  if cardinality(names)>3 then raise exception using errcode='22023',message='Use at most three distinct GitHub mention names.';end if;
 end if;
 project:=(input->>'projectId')::uuid;comment:=(input->>'commentId')::uuid;request:=(input->>'requestId')::uuid;
 actor:=private.lock_engagement_target(project,true);
 if input->>'makerUsername' is not null then
  select p.github_username into maker_name from public.project_listings l join public.profiles p on p.github_id=l.maker_github_id where l.project_id=project;
  if lower(input->>'makerUsername') is distinct from lower(maker_name) then raise exception using errcode='40001',message='The maker GitHub username changed. Refresh before tagging.';end if;
 end if;
 payload:=sha256(convert_to(input::text,'UTF8'));
 select * into row from private.comments where id=comment for update;
 if found and (row.project_id<>project or row.author_id is distinct from actor) then raise exception using errcode='42501',message='This feedback is unavailable.';end if;
 if operation<>'create' and row.id is null then raise exception using errcode='42501',message='This feedback is unavailable.';end if;
 if row.id is not null then parent:=row.parent_id;end if;
 if parent is not null then perform 1 from private.comments where id=parent for share;end if;
 if operation<>'delete' and (parent is not null and not private.comment_visible(parent)) then raise exception using errcode='42501',message='The feedback parent is unavailable.';end if;
 if operation<>'delete' and row.id is not null and row.visibility<>'visible' then raise exception using errcode='42501',message='This feedback is unavailable.';end if;
 if parent is not null and not exists(select 1 from private.comments root where root.id=parent and root.project_id=project and root.parent_id is null) then raise exception using errcode='22023',message='Replies require a root on the same project.';end if;
 select * into receipt from private.comment_requests where actor_id=actor and request_id=request;
 if found then
  if receipt.project_id<>project or receipt.comment_id<>comment or receipt.input_hash<>payload then raise exception using errcode='22023',message='Feedback request ID was reused.';end if;
  return private.comment_result(comment);
 end if;
 if (select count(*) from private.comment_requests where actor_id=actor and created_at>clock_timestamp()-interval '1 minute')>=10
  or (select count(*) from private.comment_requests where actor_id=actor and created_at>clock_timestamp()-interval '1 hour')>=100 then raise exception using errcode='54000',message='Feedback rate limit reached. Wait before submitting again.';end if;
 if operation='create' then
  if row.id is not null then raise exception using errcode='22023',message='Feedback identity was already used.';end if;
  if parent is not null and (select count(*) from private.comments where parent_id=parent and state='visible')>=20 then raise exception using errcode='P0501',message='This feedback already has 20 replies.';end if;
  insert into private.comments(id,project_id,author_id,parent_id,body) values(comment,project,actor,parent,clean_body) returning * into row;
  effective:=true;
 else
  if row.revision<>expected then raise exception using errcode='40001',message='Feedback changed. Review the latest version.';end if;
  if row.state='deleted' and operation='edit' then raise exception using errcode='42501',message='Deleted feedback cannot be edited.';end if;
  effective:=case when operation='delete' then row.state<>'deleted' else row.body is distinct from clean_body end;
  if effective then update private.comments set body=case when operation='delete' then '' else clean_body end,state=case when operation='delete' then 'deleted' else state end,
   revision=revision+1,updated_at=clock_timestamp() where id=comment returning * into row;end if;
 end if;
 if effective then
  insert into private.comment_events(comment_id,project_id,actor_id,kind) values(comment,project,actor,case operation when 'create' then 'created' when 'edit' then 'edited' else 'deleted' end) returning id into event;
  if operation='delete' then update private.comment_mentions set active=false where comment_id=comment;
  else
   select coalesce(array_agg(distinct recipient_id)filter(where recipient_id is not null),'{}') into previous from private.comment_mentions where comment_id=comment and active;
   update private.comment_mentions set active=false where comment_id=comment and not(username=any(names));
   foreach name in array names loop
    select * into binding from private.comment_mentions where comment_id=comment and username=name;
    if found then
     recipient:=binding.recipient_id;
     update private.comment_mentions set active=true where comment_id=comment and username=name;
    else
     select a.auth_user_id into recipient from private.accounts a join public.profiles p on p.github_id=a.github_id
      where lower(p.github_username)=name and private.eligible_engagement_account(a.auth_user_id);
     insert into private.comment_mentions(comment_id,username,recipient_id) values(comment,name,recipient);
    end if;
    if recipient is not null and recipient<>actor and not(recipient=any(previous)) and private.eligible_engagement_account(recipient) then
     insert into private.comment_event_mentions(event_id,recipient_id) values(event,recipient) on conflict do nothing;
    end if;
   end loop;
   if (select count(*) from private.comment_event_mentions m join private.comment_events e on e.id=m.event_id where e.actor_id=actor and e.created_at>clock_timestamp()-interval '1 hour')>30 then
    raise exception using errcode='P0502',message='Mention recipient limit reached. Wait before tagging more accounts.';end if;
  end if;
 end if;
 insert into private.comment_requests(actor_id,request_id,project_id,comment_id,event_id,input_hash) values(actor,request,project,comment,event,payload);
 return private.comment_result(comment);
end;$$;
grant execute on function public.mutate_comment(jsonb) to authenticated;

create function private.comments_account_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from private.comment_requests where actor_id=old.auth_user_id;
 delete from private.comment_event_mentions m where m.recipient_id=old.auth_user_id or exists(select 1 from private.comment_events e where e.id=m.event_id and e.actor_id=old.auth_user_id);
 delete from private.comment_mentions m where exists(select 1 from private.comments c where c.id=m.comment_id and c.author_id=old.auth_user_id);
 update private.comment_mentions set recipient_id=null where recipient_id=old.auth_user_id;
 update private.comment_events set actor_id=null where actor_id=old.auth_user_id;
 update private.comments set author_id=null,body='',state='deleted',revision=revision+1,updated_at=clock_timestamp() where author_id=old.auth_user_id;
 return old;
end;$$;
create trigger comments_account_cleanup before delete on private.accounts for each row execute function private.comments_account_cleanup();
create function private.comments_project_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.state='deleted' then
  delete from private.comment_requests where project_id=new.id;
  delete from private.comment_event_mentions m where exists(select 1 from private.comment_events e where e.id=m.event_id and e.project_id=new.id);
  delete from private.comment_mentions m where exists(select 1 from private.comments c where c.id=m.comment_id and c.project_id=new.id);
  delete from private.comment_events where project_id=new.id;
  delete from private.comments where project_id=new.id;
 end if;
 return new;
end;$$;
create trigger comments_project_cleanup after update on private.projects for each row execute function private.comments_project_cleanup();
create or replace function private.engagement_json(project uuid,actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare p private.projects%rowtype;result jsonb;clicks jsonb;
begin
 select * into p from private.projects where id=project;
 if not found or not exists(select 1 from public.project_listings where project_id=project) then return null;end if;
 result:=jsonb_build_object('projectId',project,'asOf',clock_timestamp(),'publishedAt',p.first_published_at,
  'feedbackContributors',private.feedback_contributors(project),'votes',(select count(*) from private.vote_intervals v where v.project_id=project and v.removed_at is null and not v.invalidated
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

commit;
