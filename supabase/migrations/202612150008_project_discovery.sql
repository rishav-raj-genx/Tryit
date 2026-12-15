-- Recovery: forward-fix read RPCs; preserve publication times, private drafts and visibility.
begin;
create function private.project_listing_json(project uuid) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('projectId',p.project_id,'title',p.title,'tagline',p.tagline,'description',p.description,'tags',p.tags,
 'liveUrl',p.live_url,'repositoryUrl',p.repository_url,'firstPublishedAt',p.first_published_at,'makerGithubId',p.maker_github_id,
 'makerGithubUsername',p.maker_github_username,'makerDisplayName',p.maker_display_name,'images',coalesce((select jsonb_agg(jsonb_build_object(
 'imageId',s.image_id,'projectId',s.project_id,'position',s.position,'alt',s.alt,'displayWidth',s.display_width,'displayHeight',s.display_height,
 'thumbnailWidth',s.thumbnail_width,'thumbnailHeight',s.thumbnail_height) order by s.position) from public.project_screenshots s where s.project_id=p.project_id),'[]'))
 from public.project_listings p where p.project_id=project;
$$;
create function public.get_public_project(project_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select private.project_listing_json(project_id);
$$;
grant execute on function public.get_public_project(uuid) to anon,authenticated;
create function public.list_public_projects(input jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare query text;tag text;maker text;page_size numeric;cursor_time timestamptz;cursor_id uuid;anchor_time timestamptz;anchor_id uuid;point jsonb;result jsonb;
begin
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['q','tag','makerGithubId','cursor','snapshot','limit']) or (select count(*) from jsonb_object_keys(input))<>6
  or jsonb_typeof(input->'q') is distinct from 'string' or jsonb_typeof(input->'tag') is distinct from 'string' or jsonb_typeof(input->'limit') is distinct from 'number' then
  raise exception using errcode='22023',message='Invalid project search.';end if;
 query:=private.project_text(input->>'q',120);tag:=lower(private.project_text(input->>'tag',24));page_size:=(input->>'limit')::numeric;
 maker:=input->>'makerGithubId';
 if (jsonb_typeof(input->'makerGithubId') not in ('null','string')) or page_size<1 or page_size>20 or page_size<>trunc(page_size) or (maker is not null and maker !~ '^[1-9][0-9]{0,19}$') then raise exception using errcode='22023',message='Invalid project search.';end if;
 foreach point in array array[input->'cursor',input->'snapshot'] loop
  if point is distinct from 'null'::jsonb then
   if jsonb_typeof(point) is distinct from 'object' or not(point ?& array['publishedAt','id']) or (select count(*) from jsonb_object_keys(point))<>2
    or coalesce(point->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or coalesce(point->>'publishedAt','') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$' then raise exception using errcode='22023',message='Invalid project cursor.';end if;
  end if;
 end loop;
 cursor_time:=(input->'cursor'->>'publishedAt')::timestamptz;cursor_id:=(input->'cursor'->>'id')::uuid;
 anchor_time:=(input->'snapshot'->>'publishedAt')::timestamptz;anchor_id:=(input->'snapshot'->>'id')::uuid;
 if cursor_time is not null and anchor_time is null then raise exception using errcode='22023',message='Cursor requires its search snapshot.';end if;
 if anchor_time is null then
  select p.first_published_at,p.project_id into anchor_time,anchor_id from public.project_listings p
  where (query='' or position(lower(query) in lower(p.title))>0) and (tag='' or tag=any(p.tags)) and (maker is null or p.maker_github_id=maker)
  order by p.first_published_at desc,p.project_id desc limit 1;
 end if;
 with page as(select p.project_id,p.first_published_at from public.project_listings p
  where (query='' or position(lower(query) in lower(p.title))>0) and (tag='' or tag=any(p.tags)) and (maker is null or p.maker_github_id=maker)
  and (p.first_published_at,p.project_id)<=(anchor_time,anchor_id) and (cursor_time is null or (p.first_published_at,p.project_id)<(cursor_time,cursor_id))
  order by p.first_published_at desc,p.project_id desc limit page_size::integer+1),
 visible as(select * from page order by first_published_at desc,project_id desc limit page_size::integer)
 select jsonb_build_object('projects',coalesce((select jsonb_agg(private.project_listing_json(project_id) order by first_published_at desc,project_id desc) from visible),'[]'),
  'snapshot',case when anchor_time is null then 'null'::jsonb else jsonb_build_object('publishedAt',anchor_time,'id',anchor_id) end,
  'nextCursor',case when (select count(*) from page)>page_size then (select jsonb_build_object('publishedAt',first_published_at,'id',project_id) from visible order by first_published_at,project_id limit 1) else 'null'::jsonb end) into result;
 return result;
end;
$$;
grant execute on function public.list_public_projects(jsonb) to anon,authenticated;
create or replace function public.get_own_project_images(project_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();result jsonb;
begin
 select coalesce(jsonb_agg(jsonb_build_object('imageId',i.id,'requestId',i.request_id,'position',i.position,'alt',i.alt,'status',i.status) order by i.position),'[]') into result
 from private.project_images i join private.projects p on p.id=i.project_id where p.id=get_own_project_images.project_id and p.owner_id=actor and p.state<>'deleted' and i.status<>'deleted';return result;
end;
$$;
commit;
