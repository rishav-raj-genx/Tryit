-- Recovery: restore the M08 list_public_projects definition in a new migration.
-- Preserve M15/M19 eligibility, all grants, publication/vote history, holds and closure.
begin;
create or replace function public.list_public_projects(input jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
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
 with candidates as materialized(select p.id from private.projects p
  where p.state='published' and p.visibility='visible'
  and (query='' or position(lower(query) in lower(p.title))>0) and (tag='' or tag=any(p.tags)) and (maker is null or p.maker_github_id=maker)
  and (anchor_time is null or (p.first_published_at,p.id)<=(anchor_time,anchor_id))),
 eligible as materialized(select p.id as project_id,p.first_published_at from private.eligible_projects(array(select id from candidates))p),
 boundary as(select coalesce(anchor_time,(select first_published_at from eligible order by first_published_at desc,project_id desc limit 1))as boundary_time,
  coalesce(anchor_id,(select project_id from eligible order by first_published_at desc,project_id desc limit 1))as boundary_id),
 page as materialized(select p.project_id,p.first_published_at from eligible p cross join boundary b
  where (p.first_published_at,p.project_id)<=(b.boundary_time,b.boundary_id) and (cursor_time is null or (p.first_published_at,p.project_id)<(cursor_time,cursor_id))
  order by p.first_published_at desc,p.project_id desc limit page_size::integer+1),
 visible as(select * from page order by first_published_at desc,project_id desc limit page_size::integer)
 select jsonb_build_object('projects',coalesce((select jsonb_agg(private.project_listing_json(project_id) order by first_published_at desc,project_id desc) from visible),'[]'),
  'snapshot',case when b.boundary_time is null then 'null'::jsonb else jsonb_build_object('publishedAt',b.boundary_time,'id',b.boundary_id) end,
  'nextCursor',case when (select count(*) from page)>page_size then (select jsonb_build_object('publishedAt',first_published_at,'id',project_id) from visible order by first_published_at,project_id limit 1) else 'null'::jsonb end) into result from boundary b;
 return result;
end;
$$;
commit;
