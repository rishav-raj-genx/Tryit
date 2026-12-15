-- Recovery: stop media processing/signing, retain restrictions and queued object paths,
-- and forward-fix. Delete physical objects only through Storage, never metadata-only SQL.
begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('project-screenshots','project-screenshots',false,180000,array['image/jpeg']);
create policy project_screenshots_server_only on storage.objects as restrictive for all to anon,authenticated
  using(bucket_id<>'project-screenshots') with check(bucket_id<>'project-screenshots');

create table private.project_images (
 id uuid primary key default gen_random_uuid(),project_id uuid not null references private.projects(id),
 owner_id uuid references auth.users(id),session_id uuid,request_id uuid not null,
 position integer not null check(position between 1 and 3),alt text not null,
 status text not null default 'pending' check(status in ('pending','ready','deleted')),
 display_path text unique,thumbnail_path text unique,
 display_width integer,display_height integer,display_bytes integer,
 thumbnail_width integer,thumbnail_height integer,thumbnail_bytes integer,
 created_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null default clock_timestamp()+interval '10 minutes',
 processing_started_at timestamptz,
 check(status='deleted' or (owner_id is not null and char_length(alt) between 1 and 200 and display_path is not null and thumbnail_path is not null)),
 check(status<>'ready' or (display_width between 1 and 1280 and display_height between 1 and 1280 and display_bytes between 1 and 180000
   and thumbnail_width between 1 and 256 and thumbnail_height between 1 and 256 and thumbnail_bytes between 1 and 20000)),
 unique(owner_id,request_id)
);
create unique index project_image_slots on private.project_images(project_id,position) where status in ('pending','ready');
create index project_images_owner_rate on private.project_images(owner_id,created_at);
create index project_images_expiry on private.project_images(expires_at) where status='pending';
create table private.image_cleanup (
 image_id uuid primary key references private.project_images(id),display_path text not null,thumbnail_path text not null,
 finalize_after timestamptz not null,next_attempt_at timestamptz not null default clock_timestamp(),
 lease_id uuid,locked_until timestamptz,attempts integer not null default 0 check(attempts>=0)
);
alter table private.project_images enable row level security;
alter table private.image_cleanup enable row level security;
revoke all on private.project_images,private.image_cleanup from public,anon,authenticated,service_role;

create function private.require_media_server() returns void language plpgsql set search_path='' as $$
begin if auth.role() is distinct from 'service_role' then raise exception using errcode='42501',message='Trusted media server required.';end if;end;
$$;
create function private.retire_image(image_id uuid,detach boolean default false) returns void language plpgsql set search_path='' as $$
declare image private.project_images%rowtype;
begin
 select * into image from private.project_images i where i.id=image_id for update;
 if not found then return;end if;
 if image.display_path is not null then
  insert into private.image_cleanup(image_id,display_path,thumbnail_path,finalize_after)
   values(image.id,image.display_path,image.thumbnail_path,case when image.status='ready' then clock_timestamp() else image.expires_at+interval '60 seconds' end)
   on conflict on constraint image_cleanup_pkey do update set next_attempt_at=least(private.image_cleanup.next_attempt_at,clock_timestamp());
 end if;
 update private.project_images set status='deleted',alt='',owner_id=case when detach then null else owner_id end,session_id=null where id=image_id;
end;
$$;
create function private.project_media_lifecycle() returns trigger language plpgsql set search_path='' as $$
declare image record;
begin
 if new.state='deleted' then
  for image in select id from private.project_images where project_id=new.id order by id loop perform private.retire_image(image.id,new.owner_id is null);end loop;
 end if;
 return new;
end;
$$;
create trigger project_media_lifecycle after update on private.projects for each row execute function private.project_media_lifecycle();
create function private.project_media_publish() returns trigger language plpgsql set search_path='' as $$
begin
 if new.state='published' and old.state<>'published' and exists(select 1 from private.project_images where project_id=new.id and status='pending') then
  raise exception using errcode='55000',message='Finish or remove pending screenshots before publishing.';
 end if;return new;
end;
$$;
create trigger project_media_publish before update on private.projects for each row execute function private.project_media_publish();

create function private.lock_media_owner(project_id uuid,allow_restricted boolean default false) returns uuid
language plpgsql set search_path='' as $$
declare actor uuid;p private.projects%rowtype;
begin
 perform 1 from auth.users where id=auth.uid() for update;actor:=private.require_active_member();
 select * into p from private.projects where id=project_id for update;
 if not found or p.owner_id is distinct from actor or p.state='deleted' or (not allow_restricted and p.visibility<>'visible') then
  raise exception using errcode='42501',message='This project is unavailable.';
 end if;return actor;
end;
$$;
create function public.reserve_project_image(input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid;project uuid;request uuid;revision numeric;alt_text text;image private.project_images%rowtype;slot integer;prefix text;
begin
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['projectId','requestId','expectedRevision','alt']) or (select count(*) from jsonb_object_keys(input))<>4
  or jsonb_typeof(input->'expectedRevision') is distinct from 'number' or jsonb_typeof(input->'alt') is distinct from 'string'
  or coalesce(input->>'projectId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  or coalesce(input->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
  raise exception using errcode='22023',message='Invalid screenshot reservation.';
 end if;
 revision:=(input->>'expectedRevision')::numeric;alt_text:=private.project_text(input->>'alt',200);
 if revision<0 or revision>2147483647 or revision<>trunc(revision) or alt_text='' then raise exception using errcode='22023',message='Alt text and current project revision are required.';end if;
 project:=(input->>'projectId')::uuid;request:=(input->>'requestId')::uuid;actor:=private.lock_media_owner(project);
 select * into image from private.project_images i where i.owner_id=actor and i.request_id=request;
 if found then
  if image.project_id<>project or image.alt<>alt_text or image.status='deleted' then raise exception using errcode='40001',message='Screenshot request must be reconciled.';end if;
  return jsonb_build_object('imageId',image.id,'status',image.status,'revision',(select p.revision from private.projects p where p.id=project));
 end if;
 if (select p.revision from private.projects p where p.id=project)<>revision then raise exception using errcode='40001',message='A newer project revision exists.';end if;
 for image in select * from private.project_images where project_id=project and status='pending' and expires_at<=clock_timestamp() order by id loop
  perform private.retire_image(image.id);
 end loop;
 if (select count(*) from private.project_images where owner_id=actor and created_at>clock_timestamp()-interval '1 hour')>=20 then
  raise exception using errcode='54000',message='Screenshot limit reached. Try again later.';
 end if;
 select s into slot from generate_series(1,3) s where not exists(select 1 from private.project_images i where i.project_id=project and i.position=s and i.status in ('pending','ready')) order by s limit 1;
 if slot is null then raise exception using errcode='54000',message='Use at most three screenshots.';end if;
 image.id:=gen_random_uuid();
 select p.maker_github_id||'/'||project::text||'/'||image.id::text||'/'||gen_random_uuid()::text into prefix from private.projects p where p.id=project;
 update private.projects set revision=private.projects.revision+1,updated_at=clock_timestamp() where id=project;
 insert into private.project_images(id,project_id,owner_id,session_id,request_id,position,alt,display_path,thumbnail_path)
 values(image.id,project,actor,(auth.jwt()->>'session_id')::uuid,request,slot,alt_text,prefix||'/display.jpg',prefix||'/thumbnail.jpg');
 return jsonb_build_object('imageId',image.id,'status','pending','revision',revision+1);
end;
$$;
grant execute on function public.reserve_project_image(jsonb) to authenticated;

create function public.claim_project_image(image_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare image private.project_images%rowtype;p private.projects%rowtype;
begin
 perform private.require_media_server();
 select p1.* into p from private.projects p1 join private.project_images i on i.project_id=p1.id where i.id=image_id for update of p1;
 select * into image from private.project_images where id=image_id for update;
 if image.id is null or image.status<>'pending' or image.processing_started_at is not null or image.expires_at<=clock_timestamp()
  or p.state='deleted' or p.visibility<>'visible' or not exists(select 1 from public.profiles u where u.github_id=p.maker_github_id and private.profile_visible(u.github_id,u.github_username))
  or not exists(select 1 from auth.sessions s where s.id=image.session_id and s.user_id=image.owner_id and (s.not_after is null or s.not_after>now())) then
  raise exception using errcode='42501',message='Screenshot processing is unavailable.';
 end if;
 update private.project_images set processing_started_at=clock_timestamp() where id=image_id;
 return jsonb_build_object('imageId',image.id,'displayPath',image.display_path,'thumbnailPath',image.thumbnail_path);
end;
$$;
grant execute on function public.claim_project_image(uuid) to service_role;

create function public.complete_project_image(input jsonb) returns jsonb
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
 if image.id is null or image.status<>'pending' or image.processing_started_at is null or image.expires_at<=clock_timestamp() or p.state='deleted' or p.visibility<>'visible'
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
grant execute on function public.complete_project_image(jsonb) to service_role;

create function public.remove_project_image(input jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare project uuid;actor uuid;image uuid;revision numeric;
begin
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['imageId','expectedRevision']) or (select count(*) from jsonb_object_keys(input))<>2
  or coalesce(input->>'imageId','') !~* '^[0-9a-f-]{36}$' or jsonb_typeof(input->'expectedRevision') is distinct from 'number' then raise exception using errcode='22023',message='Invalid screenshot removal.';end if;
 image:=(input->>'imageId')::uuid;revision:=(input->>'expectedRevision')::numeric;
 if revision<0 or revision>2147483647 or revision<>trunc(revision) then raise exception using errcode='22023',message='Invalid screenshot revision.';end if;
 select i.project_id into project from private.project_images i where i.id=image;
 actor:=private.lock_media_owner(project,true);
 if not exists(select 1 from private.project_images where id=image and owner_id=actor) then raise exception using errcode='42501',message='Screenshot unavailable.';end if;
 if (select status from private.project_images where id=image)='deleted' then return true;end if;
 if (select p.revision from private.projects p where p.id=project)<>revision then raise exception using errcode='40001',message='A newer project revision exists.';end if;
 perform private.retire_image(image);update private.projects set revision=private.projects.revision+1,updated_at=clock_timestamp() where id=project;return true;
end;
$$;
grant execute on function public.remove_project_image(jsonb) to authenticated;

create function public.fail_project_image(image_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare project uuid;
begin
 perform private.require_media_server();select i.project_id into project from private.project_images i where i.id=image_id;
 perform 1 from private.projects where id=project for update;
 if exists(select 1 from private.project_images where id=image_id and status='pending') then perform private.retire_image(image_id);end if;return true;
end;
$$;
grant execute on function public.fail_project_image(uuid) to service_role;

create view public.project_screenshots with(security_barrier=true) as
 select i.id as image_id,i.project_id,i.position,i.alt,i.display_width,i.display_height,i.thumbnail_width,i.thumbnail_height
 from private.project_images i join public.project_listings p on p.project_id=i.project_id where i.status='ready';
grant select on public.project_screenshots to anon,authenticated;
create function public.get_own_project_images(project_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();result jsonb;
begin
 select coalesce(jsonb_agg(jsonb_build_object('imageId',i.id,'position',i.position,'alt',i.alt,'status',i.status) order by i.position),'[]') into result
 from private.project_images i join private.projects p on p.id=i.project_id where p.id=get_own_project_images.project_id and p.owner_id=actor and p.state<>'deleted' and i.status<>'deleted';return result;
end;
$$;
grant execute on function public.get_own_project_images(uuid) to authenticated;
create function public.own_image_target(image_id uuid,variant text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();result jsonb;
begin
 if variant not in ('display','thumbnail') or variant is null then raise exception using errcode='22023',message='Invalid image variant.';end if;
 select jsonb_build_object('path',case when variant='display' then i.display_path else i.thumbnail_path end) into result
 from private.project_images i join private.projects p on p.id=i.project_id where i.id=image_id and i.status='ready' and p.owner_id=actor and p.state<>'deleted';return result;
end;
$$;
grant execute on function public.own_image_target(uuid,text) to authenticated;
create function public.public_image_target(image_id uuid,variant text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 perform private.require_media_server();if variant not in ('display','thumbnail') or variant is null then raise exception using errcode='22023',message='Invalid image variant.';end if;
 select jsonb_build_object('path',case when variant='display' then i.display_path else i.thumbnail_path end) into result
 from private.project_images i join public.project_screenshots s on s.image_id=i.id where i.id=public_image_target.image_id;return result;
end;
$$;
grant execute on function public.public_image_target(uuid,text) to service_role;

create function public.claim_image_cleanup() returns jsonb
language plpgsql security definer set search_path='' as $$
declare image record;parent record;result jsonb;
begin
 perform private.require_media_server();
 -- Lock parent then image, matching completion/removal; never hold an image while waiting for a parent.
 for parent in select p.id from private.projects p where exists(select 1 from private.project_images i where i.project_id=p.id and i.status='pending' and i.expires_at<=clock_timestamp()) order by p.id for update skip locked limit 6 loop
  for image in select i.id from private.project_images i where i.project_id=parent.id and i.status='pending' and i.expires_at<=clock_timestamp() order by i.id loop perform private.retire_image(image.id);end loop;
 end loop;
 with jobs as(select image_id from private.image_cleanup where next_attempt_at<=clock_timestamp() and (locked_until is null or locked_until<=clock_timestamp()) order by next_attempt_at,image_id for update skip locked limit 10),
 claimed as(update private.image_cleanup c set lease_id=gen_random_uuid(),locked_until=clock_timestamp()+interval '30 seconds',attempts=attempts+1 from jobs where c.image_id=jobs.image_id returning c.*)
 select coalesce(jsonb_agg(jsonb_build_object('imageId',image_id,'leaseId',lease_id,'displayPath',display_path,'thumbnailPath',thumbnail_path)),'[]') into result from claimed;return result;
end;
$$;
grant execute on function public.claim_image_cleanup() to service_role;
create function public.finish_image_cleanup(image_id uuid,lease_id uuid,succeeded boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare job private.image_cleanup%rowtype;project uuid;
begin
 perform private.require_media_server();
 select i.project_id into project from private.project_images i where i.id=finish_image_cleanup.image_id;
 perform 1 from private.projects where id=project for update;
 perform 1 from private.project_images where id=finish_image_cleanup.image_id for update;
 select * into job from private.image_cleanup c where c.image_id=finish_image_cleanup.image_id for update;
 if not found or job.lease_id is distinct from lease_id then raise exception using errcode='40001',message='Cleanup lease changed.';end if;
 if succeeded and job.finalize_after<=clock_timestamp() then
  update private.project_images set display_path=null,thumbnail_path=null,display_width=null,display_height=null,display_bytes=null,thumbnail_width=null,thumbnail_height=null,thumbnail_bytes=null where id=job.image_id;
  delete from private.image_cleanup c where c.image_id=job.image_id;
 else update private.image_cleanup c set lease_id=null,locked_until=null,next_attempt_at=clock_timestamp()+interval '60 seconds' where c.image_id=job.image_id;end if;
 return true;
end;
$$;
grant execute on function public.finish_image_cleanup(uuid,uuid,boolean) to service_role;
commit;
