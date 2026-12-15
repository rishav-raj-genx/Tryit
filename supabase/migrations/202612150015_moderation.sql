-- Recovery: restrict admin_moderate execution and forward-fix. Preserve active restrictions,
-- publication/deletion history and private audit. Never undo populated restrictions by rollback.
begin;
alter table private.projects add column moderation_base_visibility text not null default 'visible' check(moderation_base_visibility in ('visible','hidden','removed'));
update private.projects set moderation_base_visibility=visibility;
alter table private.comments add column moderation_base_visibility text not null default 'visible' check(moderation_base_visibility in ('visible','hidden','removed'));
update private.comments set moderation_base_visibility=visibility;
-- Revision zero has no author edit; normalize independent creation timestamp defaults.
update private.comments set updated_at=created_at where revision=0;
alter table private.accounts add column moderation_base_status text not null default 'active' check(moderation_base_status in ('pending','active','suspended','closed'));
alter table private.accounts add column moderation_revision integer not null default 0 check(moderation_revision>=0);
update private.accounts set moderation_base_status=status;
create table private.moderation_restrictions (
 id uuid primary key default gen_random_uuid(),case_id uuid not null references private.report_cases(id),
 target_type text not null check(target_type in ('project','comment','account')),target_id uuid not null,
 level text not null check(level in ('hidden','removed','suspended')),active boolean not null default true,
 created_at timestamptz not null default clock_timestamp(),released_at timestamptz,
 check((target_type='account')=(level='suspended')),check(active=(released_at is null))
);
create index moderation_active_target on private.moderation_restrictions(target_type,target_id) where active;
create table private.moderation_events (
 id uuid primary key default gen_random_uuid(),actor_id uuid not null,case_id uuid not null references private.report_cases(id),
 target_type text not null check(target_type in ('project','comment','account')),target_id uuid not null,
 action text not null check(action in ('hide','remove','restore','dismiss','suspend','reinstate')),
 reason_code text not null check(reason_code in ('harmful_link','impersonation','harassment','privacy_leak','spam','suspected_unlawful','rights')),
 reason text not null check(char_length(reason) between 1 and 500),
 previous_state jsonb not null,new_state jsonb not null,created_at timestamptz not null default clock_timestamp(),
 correlation_id uuid not null unique,input_hash bytea not null,result jsonb not null
);
create index moderation_event_target on private.moderation_events(target_type,target_id,created_at desc,id desc);
alter table private.moderation_restrictions enable row level security;
alter table private.moderation_events enable row level security;
revoke all on private.moderation_restrictions,private.moderation_events from public,anon,authenticated,service_role;
create function private.moderation_level(kind text,target uuid) returns text language sql stable security definer set search_path='' as $$
 select coalesce((select r.level from private.moderation_restrictions r where r.target_type=kind and r.target_id=target and r.active
 order by case r.level when 'removed' then 3 when 'suspended' then 2 else 1 end desc,r.id limit 1),'visible');
$$;
create function private.content_visibility(kind text,target uuid,base text) returns text language sql stable security definer set search_path='' as $$
 select case when base='removed' or private.moderation_level(kind,target)='removed' then 'removed'
 when base='hidden' or private.moderation_level(kind,target)='hidden' then 'hidden' else 'visible' end;
$$;
create function private.moderation_projection() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='accounts' then
  if tg_op='INSERT' then new.moderation_base_status:=new.status;
  elsif pg_trigger_depth()=1 and new.status is distinct from old.status then new.moderation_base_status:=new.status;end if;
  if private.moderation_level('account',new.auth_user_id)='suspended' and new.moderation_base_status<>'closed' then new.status:='suspended';else new.status:=new.moderation_base_status;end if;
  if new.role='admin' and new.status<>'active' then
   if tg_op='INSERT' or new.role is distinct from old.role then raise exception using errcode='42501',message='A restricted account cannot receive admin authority.';end if;
   new.role:='member';
  end if;
  if tg_op='UPDATE' and pg_trigger_depth()=1 and (new.status is distinct from old.status or new.role is distinct from old.role or new.moderation_base_status is distinct from old.moderation_base_status) then new.moderation_revision:=old.moderation_revision+1;end if;
 else
  if tg_table_name='comments' and tg_op='INSERT' then new.updated_at:=new.created_at;end if;
  if tg_op='INSERT' then new.moderation_base_visibility:=new.visibility;
  elsif pg_trigger_depth()=1 and new.visibility is distinct from old.visibility then new.moderation_base_visibility:=new.visibility;end if;
  new.visibility:=private.content_visibility(case when tg_table_name='projects' then 'project' else 'comment' end,new.id,new.moderation_base_visibility);
 end if;
 return new;
end;$$;
create trigger aaa_moderation_projection before insert or update on private.projects for each row execute function private.moderation_projection();
create trigger aaa_moderation_projection before insert or update on private.comments for each row execute function private.moderation_projection();
create trigger aaa_moderation_projection before insert or update on private.accounts for each row execute function private.moderation_projection();
create function private.refresh_moderation_target() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and (new.target_type<>old.target_type or new.target_id<>old.target_id or new.case_id<>old.case_id) then raise exception using errcode='42501',message='Restriction identity is immutable.';end if;
 if new.target_type='project' then update private.projects set visibility=private.content_visibility('project',id,moderation_base_visibility),revision=revision+1,updated_at=clock_timestamp() where id=new.target_id;
 elsif new.target_type='comment' then update private.comments set visibility=private.content_visibility('comment',id,moderation_base_visibility),revision=revision+1 where id=new.target_id;
 else update private.accounts set status=case when private.moderation_level('account',auth_user_id)='suspended' then 'suspended' else moderation_base_status end,role='member',moderation_revision=moderation_revision+1 where auth_user_id=new.target_id;end if;
 return new;
end;$$;
create trigger refresh_moderation_target after insert or update on private.moderation_restrictions for each row execute function private.refresh_moderation_target();
create function private.immutable_moderation_event() returns trigger language plpgsql set search_path='' as $$
begin
 if session_user not in ('postgres','supabase_admin') then raise exception using errcode='42501',message='Moderation events are application-append-only.';end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;
create trigger immutable_moderation_event before update or delete on private.moderation_events for each row execute function private.immutable_moderation_event();

create function private.account_eligible(actor uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.accounts a join public.profiles p on p.github_id=a.github_id join auth.users u on u.id=a.auth_user_id
 join auth.identities i on i.user_id=a.auth_user_id where a.auth_user_id=actor and a.status='active'
 and private.moderation_level('account',a.auth_user_id)='visible' and not exists(select 1 from private.account_closures where github_hash=private.identity_hash(a.github_id))
 and i.provider='github' and i.provider_id=a.github_id and i.identity_data->>'sub'=a.github_id and i.identity_data->>'user_name'=p.github_username
 and u.deleted_at is null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
 and (select count(*) from auth.identities all_ids where all_ids.user_id=a.auth_user_id)=1
 and not exists(select 1 from auth.identities other where other.provider='github' and other.provider_id<>a.github_id and lower(other.identity_data->>'user_name')=lower(p.github_username)));
$$;
create or replace function private.profile_visible(target text,username text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.accounts a join public.profiles p on p.github_id=a.github_id where a.github_id=target and p.github_username=username and private.account_eligible(a.auth_user_id));
$$;
create function private.project_eligible(project uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.projects p join private.accounts a on a.auth_user_id=p.owner_id where p.id=project and p.state='published'
 and p.visibility='visible' and private.content_visibility('project',p.id,p.moderation_base_visibility)='visible' and p.maker_github_id=a.github_id and private.account_eligible(a.auth_user_id));
$$;
grant execute on function private.project_eligible(uuid) to anon,authenticated;
create or replace view public.project_listings with(security_barrier=true) as
 select p.id as project_id,p.title,p.tagline,p.description,p.tags,p.live_url,
 case when private.project_repository_safe(p) then p.repository_url else '' end as repository_url,p.first_published_at,
 u.github_id as maker_github_id,u.github_username as maker_github_username,u.display_name as maker_display_name
 from private.projects p join public.profiles u on u.github_id=p.maker_github_id where private.project_eligible(p.id);
create or replace function private.eligible_engagement_account(actor uuid) returns boolean language sql stable security definer set search_path='' as $$select private.account_eligible(actor);$$;
create or replace function private.repository_actor_active(actor uuid,session_id uuid) returns boolean language sql stable set search_path='' as $$
 select private.account_eligible(actor) and exists(select 1 from auth.sessions s where s.user_id=actor and s.id=session_id and (s.not_after is null or s.not_after>now()));
$$;
create function private.comment_eligible(comment uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.comments c where c.id=comment and c.state='visible' and c.visibility='visible'
 and private.content_visibility('comment',c.id,c.moderation_base_visibility)='visible' and private.account_eligible(c.author_id) and private.project_eligible(c.project_id)
 and (c.parent_id is null or exists(select 1 from private.comments root where root.id=c.parent_id and root.project_id=c.project_id and root.parent_id is null
 and root.state='visible' and root.visibility='visible' and private.content_visibility('comment',root.id,root.moderation_base_visibility)='visible' and private.account_eligible(root.author_id))));
$$;
create or replace function private.comment_visible(comment uuid) returns boolean language sql stable security definer set search_path='' as $$select private.comment_eligible(comment);$$;
create function private.media_eligible(project uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.projects p where p.id=project and p.state<>'deleted' and p.visibility='visible'
 and private.content_visibility('project',p.id,p.moderation_base_visibility)='visible' and private.account_eligible(p.owner_id));
$$;
create or replace function public.own_image_target(image_id uuid,variant text) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();result jsonb;
begin
 if variant not in ('display','thumbnail') or variant is null then raise exception using errcode='22023',message='Invalid image variant.';end if;
 select jsonb_build_object('path',case when variant='display' then i.display_path else i.thumbnail_path end) into result from private.project_images i join private.projects p on p.id=i.project_id
 where i.id=image_id and i.status='ready' and p.owner_id=actor and private.media_eligible(p.id);return result;
end;$$;
create or replace function public.public_image_target(image_id uuid,variant text) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 perform private.require_media_server();if variant not in ('display','thumbnail') or variant is null then raise exception using errcode='22023',message='Invalid image variant.';end if;
 select jsonb_build_object('path',case when variant='display' then i.display_path else i.thumbnail_path end) into result from private.project_images i join public.project_screenshots s on s.image_id=i.id
 where i.id=public_image_target.image_id and private.media_eligible(i.project_id);return result;
end;$$;

create or replace function public.claim_project_image(image_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare image private.project_images%rowtype;p private.projects%rowtype;
begin
 perform private.require_media_server();
 select p1.* into p from private.projects p1 join private.project_images i on i.project_id=p1.id where i.id=image_id for update of p1;
 select * into image from private.project_images where id=image_id for update;
 if image.id is null or image.status<>'pending' or image.processing_started_at is not null or image.expires_at<=clock_timestamp()
  or not private.media_eligible(p.id) or not exists(select 1 from public.profiles u where u.github_id=p.maker_github_id and private.profile_visible(u.github_id,u.github_username))
  or not exists(select 1 from auth.sessions s where s.id=image.session_id and s.user_id=image.owner_id and (s.not_after is null or s.not_after>now())) then
  raise exception using errcode='42501',message='Screenshot processing is unavailable.';
 end if;
 update private.project_images set processing_started_at=clock_timestamp() where id=image_id;
 return jsonb_build_object('imageId',image.id,'displayPath',image.display_path,'thumbnailPath',image.thumbnail_path);
end;
$$;
create or replace function public.complete_project_image(input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare image private.project_images%rowtype;p private.projects%rowtype;key text;value numeric;
begin
 perform private.require_media_server();
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['imageId','displayWidth','displayHeight','displayBytes','thumbnailWidth','thumbnailHeight','thumbnailBytes'])
  or (select count(*) from jsonb_object_keys(input))<>7 or coalesce(input->>'imageId','') !~* '^[0-9a-f-]{36}$' then raise exception using errcode='22023',message='Invalid checked screenshot.';end if;
 for key in select unnest(array['displayWidth','displayHeight','displayBytes','thumbnailWidth','thumbnailHeight','thumbnailBytes']) loop
  if jsonb_typeof(input->key) is distinct from 'number' then raise exception using errcode='22023',message='Invalid checked screenshot.';end if;
  value:=(input->>key)::numeric;
  if value<1 or value<>trunc(value) or value>(case when key='displayBytes' then 180000 when key='thumbnailBytes' then 20000 when key like 'display%' then 1280 else 256 end) then
   raise exception using errcode='22023',message='Invalid checked screenshot.';
  end if;
 end loop;
 select p1.* into p from private.projects p1 join private.project_images i on i.project_id=p1.id where i.id=(input->>'imageId')::uuid for update of p1;
 select * into image from private.project_images where id=(input->>'imageId')::uuid for update;
 if image.id is null or image.status<>'pending' or image.processing_started_at is null or image.expires_at<=clock_timestamp() or not private.media_eligible(p.id)
  or not exists(select 1 from public.profiles u where u.github_id=p.maker_github_id and private.profile_visible(u.github_id,u.github_username))
  or not exists(select 1 from auth.sessions s where s.id=image.session_id and s.user_id=image.owner_id and (s.not_after is null or s.not_after>now())) then
  raise exception using errcode='42501',message='Screenshot processing is unavailable.';
 end if;
 if not exists(select 1 from storage.objects where bucket_id='project-screenshots' and name=image.display_path and metadata->>'mimetype'='image/jpeg' and (metadata->>'size')::numeric=(input->>'displayBytes')::numeric)
  or not exists(select 1 from storage.objects where bucket_id='project-screenshots' and name=image.thumbnail_path and metadata->>'mimetype'='image/jpeg' and (metadata->>'size')::numeric=(input->>'thumbnailBytes')::numeric) then
  raise exception using errcode='55000',message='Both checked variants must be stored before acceptance.';
 end if;
 update private.project_images set status='ready',display_width=(input->>'displayWidth')::integer,display_height=(input->>'displayHeight')::integer,display_bytes=(input->>'displayBytes')::integer,
  thumbnail_width=(input->>'thumbnailWidth')::integer,thumbnail_height=(input->>'thumbnailHeight')::integer,thumbnail_bytes=(input->>'thumbnailBytes')::integer where id=image.id;
 update private.projects set revision=revision+1,updated_at=clock_timestamp() where id=p.id;
 return jsonb_build_object('imageId',image.id,'status','ready');
end;
$$;

create function private.moderation_snapshot(kind text,target uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select case when kind='project' then (select jsonb_build_object('revision',revision,'state',state,'visibility',visibility) from private.projects where id=target)
 when kind='comment' then (select jsonb_build_object('revision',revision,'state',state,'visibility',visibility) from private.comments where id=target)
 when kind='account' then (select jsonb_build_object('revision',moderation_revision,'state',status,'visibility',case when status='active' then 'visible' else 'hidden' end,'role',role) from private.accounts where auth_user_id=target) end;
$$;
create function public.admin_moderate(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;identity_row record;kind text;target uuid;operation text;correlation uuid;expected numeric;case_expected numeric;case_key uuid;hold_key uuid;reason_text text;key text;
 owner_id uuid;maker_id uuid;project_id uuid;locked_owner uuid;before_state jsonb;after_state jsonb;before_case text;case_row private.report_cases%rowtype;hold private.moderation_restrictions%rowtype;old_event private.moderation_events%rowtype;digest bytea;event_id uuid:=gen_random_uuid();result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 select * into identity_row from private.github_identity();actor:=identity_row.user_id;
 if not exists(select 1 from private.accounts a where a.auth_user_id=actor and a.role='admin' and private.account_eligible(actor)) then raise exception using errcode='42501',message='This action is unavailable for this account.';end if;
 if jsonb_typeof(input) is distinct from 'object' or (select count(*) from jsonb_object_keys(input))<>11 or not(input ?& array['action','targetType','targetId','caseId','restrictionId','expectedRevision','expectedCaseRevision','reasonCode','reason','confirmation','correlationId']) then raise exception using errcode='22023',message='Invalid moderation request.';end if;
 kind:=input->>'targetType';operation:=input->>'action';
 if kind is null or kind not in ('project','comment','account') or operation is null or operation not in ('hide','remove','restore','dismiss','suspend','reinstate')
 or input->'confirmation' is distinct from to_jsonb(upper(operation)) or coalesce(input->>'reasonCode','') not in ('harmful_link','impersonation','harassment','privacy_leak','spam','suspected_unlawful','rights')
 or jsonb_typeof(input->'reason') is distinct from 'string' then raise exception using errcode='22023',message='Choose a moderation action, reason and explicit confirmation.';end if;
 reason_text:=btrim(input->>'reason');if char_length(reason_text) not between 1 and 500 or regexp_replace(reason_text,E'[\n\r\t]','','g') ~ '[[:cntrl:]]' then raise exception using errcode='22023',message='A plain-text reason of 1–500 characters is required.';end if;
 foreach key in array array['targetId','correlationId'] loop if jsonb_typeof(input->key) is distinct from 'string' or coalesce(input->>key,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='Invalid moderation identity.';end if;end loop;
 foreach key in array array['caseId','restrictionId'] loop if input->key<>'null'::jsonb and (jsonb_typeof(input->key) is distinct from 'string' or coalesce(input->>key,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then raise exception using errcode='22023',message='Invalid case or restriction.';end if;end loop;
 foreach key in array array['expectedRevision','expectedCaseRevision'] loop if input->key<>'null'::jsonb and (jsonb_typeof(input->key) is distinct from 'number' or (input->>key)::numeric<0 or (input->>key)::numeric>=2147483646 or (input->>key)::numeric<>trunc((input->>key)::numeric)) then raise exception using errcode='22023',message='Invalid moderation revision.';end if;end loop;
 target:=(input->>'targetId')::uuid;correlation:=(input->>'correlationId')::uuid;case_key:=(input->>'caseId')::uuid;hold_key:=(input->>'restrictionId')::uuid;expected:=(input->>'expectedRevision')::numeric;case_expected:=(input->>'expectedCaseRevision')::numeric;
 if (kind='account' and operation not in ('suspend','reinstate','dismiss')) or (kind<>'account' and operation in ('suspend','reinstate'))
 or (operation='dismiss' and (case_key is null or expected is not null or hold_key is not null)) or (operation<>'dismiss' and expected is null)
 or (operation in ('restore','reinstate') and hold_key is null) or ((case_key is null)<>(case_expected is null)) then raise exception using errcode='22023',message='Invalid action target or revision.';end if;
 if kind='project' then select p.owner_id,p.id into owner_id,project_id from private.projects p where p.id=target;
 elsif kind='comment' then select c.author_id,c.project_id,p.owner_id into owner_id,project_id,maker_id from private.comments c join private.projects p on p.id=c.project_id where c.id=target;
 else owner_id:=target;end if;
 -- Match existing Auth/account -> project -> comment lock order; order all participating Auth rows.
 perform 1 from auth.users u where u.id in(actor,owner_id,maker_id) order by u.id for update;
 perform private.require_active_member(true);
 perform pg_advisory_xact_lock(hashtextextended('tryit:moderation:'||correlation::text,0));
 digest:=sha256(convert_to(input::text,'UTF8'));select * into old_event from private.moderation_events where correlation_id=correlation;
 if found then if old_event.actor_id<>actor or old_event.input_hash<>digest then raise exception using errcode='40001',message='This correlation ID is already used.';end if;return old_event.result;end if;
 if project_id is not null then perform 1 from private.projects p where p.id=project_id for update;end if;
 if kind='project' then select p.owner_id into locked_owner from private.projects p where p.id=target for update;
 elsif kind='comment' then select c.author_id into locked_owner from private.comments c where c.id=target for update;
 else select a.auth_user_id into locked_owner from private.accounts a where a.auth_user_id=target for update;end if;
 before_state:=private.moderation_snapshot(kind,target);
 if operation<>'dismiss' and (before_state is null or before_state->>'state' in ('deleted','closed')) then raise exception using errcode='42501',message='The target is unavailable; author deletion cannot be restored.';end if;
 if operation<>'dismiss' and locked_owner is distinct from owner_id then raise exception using errcode='40001',message='The moderation target changed.';end if;
 if operation<>'dismiss' and (before_state->>'revision')::numeric<>expected then raise exception using errcode='40001',message='The moderation target revision changed.';end if;
 if case_key is not null then
  select * into case_row from private.report_cases where id=case_key for update;
  if not found or case_row.target_type<>kind or case_row.target_id<>target then raise exception using errcode='42501',message='Case and target do not match.';end if;
  if case_row.revision<>case_expected then raise exception using errcode='40001',message='The case revision changed.';end if;
 else
  if hold_key is not null then raise exception using errcode='22023',message='Choose the restriction case and revision.';end if;
  insert into private.report_cases(target_type,target_id,category,context,severity,status,direct) values(kind,target,input->>'reasonCode','',private.report_severity(input->>'reasonCode'),'in_review',true) returning * into case_row;case_key:=case_row.id;
 end if;
 before_case:=case_row.status;
 if operation='dismiss' then
  if case_row.status not in ('open','in_review') then raise exception using errcode='40001',message='Only unresolved reports can be dismissed.';end if;
 elsif operation in ('restore','reinstate') or hold_key is not null then
  select * into hold from private.moderation_restrictions where id=hold_key for update;
  if not found or not hold.active or hold.target_type<>kind or hold.target_id<>target or hold.case_id<>case_key then raise exception using errcode='40001',message='The selected restriction changed.';end if;
  if operation='remove' and hold.level='hidden' then update private.moderation_restrictions set level='removed' where id=hold_key;
  elsif operation='restore' and kind<>'account' or operation='reinstate' and kind='account' then update private.moderation_restrictions set active=false,released_at=clock_timestamp() where id=hold_key;
  else raise exception using errcode='22023',message='Invalid restriction transition.';end if;
 else
  if (select count(*) from private.moderation_restrictions where target_type=kind and target_id=target and active)>=100 then raise exception using errcode='54000',message='Review existing restrictions before adding another.';end if;
  insert into private.moderation_restrictions(case_id,target_type,target_id,level) values(case_key,kind,target,case operation when 'hide' then 'hidden' when 'remove' then 'removed' when 'suspend' then 'suspended' end) returning id into hold_key;
 end if;
 update private.report_cases set status=case when operation='dismiss' then 'dismissed' else 'actioned' end,revision=revision+1,updated_at=clock_timestamp() where id=case_key returning * into case_row;
 after_state:=private.moderation_snapshot(kind,target);
 result:=jsonb_build_object('correlationId',correlation,'eventId',event_id,'caseId',case_key,'caseRevision',case_row.revision,'targetRevision',case when after_state is null then null else after_state->'revision' end,'restrictionId',hold_key);
 insert into private.moderation_events(id,actor_id,case_id,target_type,target_id,action,reason_code,reason,previous_state,new_state,correlation_id,input_hash,result)
 values(event_id,actor,case_key,kind,target,operation,input->>'reasonCode',reason_text,jsonb_build_object('target',before_state,'caseStatus',before_case),jsonb_build_object('target',after_state,'caseStatus',case_row.status),correlation,digest,result);
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);return result;
end;$$;
grant execute on function public.admin_moderate(jsonb) to authenticated;
create or replace function public.admin_report_target(target_type text,target_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(true);result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 if target_type='project' then select jsonb_build_object('type','project','id',p.id,'revision',p.revision,'state',p.state,'visibility',p.visibility,'text',concat_ws(E'\n',p.title,p.tagline,p.description,p.live_url,p.repository_url),'projectId',p.id) into result from private.projects p where p.id=target_id;
 elsif target_type='comment' then select jsonb_build_object('type','comment','id',c.id,'revision',c.revision,'state',c.state,'visibility',c.visibility,'text',c.body,'projectId',c.project_id) into result from private.comments c where c.id=target_id;
 elsif target_type='account' then select jsonb_build_object('type','account','id',a.auth_user_id,'revision',a.moderation_revision,'state',a.status,'visibility',case when a.status='active' then 'visible' else 'hidden' end,'text',concat_ws(E'\n',p.display_name,p.github_username,p.github_id),'projectId',null) into result from private.accounts a left join public.profiles p on p.github_id=a.github_id where a.auth_user_id=target_id;
 else raise exception using errcode='22023',message='Invalid lookup type.';end if;return result;
end;$$;
create function public.admin_moderation_state(target_type text,target_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(true);result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 select jsonb_build_object('target',public.admin_report_target(target_type,target_id),'restrictions',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'caseId',r.case_id,'caseRevision',c.revision,'level',r.level) order by r.created_at,r.id)
 from private.moderation_restrictions r join private.report_cases c on c.id=r.case_id where r.target_type=admin_moderation_state.target_type and r.target_id=admin_moderation_state.target_id and r.active),'[]'),
 'events',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'actorId',e.actor_id,'action',e.action,'reasonCode',e.reason_code,'reason',e.reason,'previous',e.previous_state,'next',e.new_state,'createdAt',e.created_at,'correlationId',e.correlation_id) order by e.created_at desc,e.id desc)
 from(select * from private.moderation_events where moderation_events.target_type=admin_moderation_state.target_type and moderation_events.target_id=admin_moderation_state.target_id order by created_at desc,id desc limit 20)e),'[]')) into result;
 return result;
end;$$;
grant execute on function public.admin_moderation_state(text,uuid) to authenticated;
create or replace function private.operator_change_account(target_user_id uuid, field text, new_value text, reason text) returns void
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
  previous:=case when field='role' then account_row.role else account_row.moderation_base_status end;
  if field='role' then update private.accounts set role=new_value where auth_user_id=target_user_id;
  else update private.accounts set status=new_value,moderation_base_status=new_value,role='member' where auth_user_id=target_user_id;end if;
  insert into private.account_operator_events(target_hash,operator,field,previous_value,new_value,reason)
    values(sha256(convert_to(target_user_id::text,'UTF8')),session_user,field,previous,new_value,btrim(reason));
end;
$$;
revoke all on function private.operator_change_account(uuid,text,text,text) from public,anon,authenticated,service_role,supabase_auth_admin;


commit;
