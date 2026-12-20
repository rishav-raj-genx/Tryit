-- Recovery: revoke the public RPC and forward-fix reads; preserve all publication/vote facts.
begin;
create function private.project_rankings(period text, periods_ago integer, page integer, as_of timestamptz)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare local_start timestamp; period_start timestamptz; period_end timestamptz; closed boolean; result jsonb;
begin
 if period is null or period not in ('week','month','year') or periods_ago is null or periods_ago<0 or periods_ago>1200
  or page is null or page<0 or page>4999 or as_of is null or not isfinite(as_of) then
  raise exception using errcode='22023',message='Invalid ranking request.';end if;
 local_start:=date_trunc(period,as_of at time zone 'Asia/Kolkata')
  - periods_ago * case period when 'week' then interval '7 days' when 'month' then interval '1 month' else interval '1 year' end;
 period_start:=local_start at time zone 'Asia/Kolkata';
 period_end:=(local_start+case period when 'week' then interval '7 days' when 'month' then interval '1 month' else interval '1 year' end) at time zone 'Asia/Kolkata';
 closed:=period_end<=as_of;
 with supporters as materialized (
  select distinct p.project_id,v.voter_id
  from public.project_listings p join private.projects owned on owned.id=p.project_id
  join private.vote_intervals v on v.project_id=p.project_id
  where p.first_published_at>=period_start and p.first_published_at<period_end and p.first_published_at<=as_of
   and v.voter_id<>owned.owner_id and not v.invalidated and private.eligible_engagement_account(v.voter_id)
   and case when closed then v.cast_at<period_end and (v.removed_at is null or v.removed_at>=period_end)
    else v.cast_at<=as_of and (v.removed_at is null or v.removed_at>as_of) end
 ), scores as (
  select project_id,count(*) as votes from supporters group by project_id
 ), ranked as materialized (
  select row_number() over(order by s.votes desc,p.first_published_at,p.project_id) as rank,s.votes,
   p.project_id,p.title,p.tagline,p.first_published_at,p.maker_github_id,p.maker_github_username,p.maker_display_name
  from scores s join public.project_listings p using(project_id)
 ), projected as materialized (
  select rank,jsonb_build_object('rank',rank,'votes',votes,'projectId',project_id,'title',title,'tagline',tagline,
   'firstPublishedAt',first_published_at,'makerGithubId',maker_github_id,'makerGithubUsername',maker_github_username,
   'makerDisplayName',maker_display_name) as row from ranked
 ), visible as (select * from projected order by rank limit 20 offset page*20)
 select jsonb_build_object('scoringVersion',1,'asOf',as_of,'timeZone','Asia/Kolkata',
  'period',jsonb_build_object('kind',period,'offset',periods_ago,'startsAt',period_start,'endsAt',period_end,'closed',closed,
   'previous',case when periods_ago<1200 then periods_ago+1 else null end,'next',case when periods_ago>0 then periods_ago-1 else null end),
  'page',page,'nextPage',case when (select count(*) from ranked)>(page+1)*20 and page<4999 then page+1 else null end,
  'total',(select count(*) from ranked),'winner',(select row from projected where rank=1),
  'projects',coalesce((select jsonb_agg(row order by rank) from visible),'[]')) into result;
 return result;
end;$$;

create function public.get_project_rankings(input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare periods_ago numeric; page_number numeric;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['period','offset','page'])
  or (select count(*) from jsonb_object_keys(input))<>3 or jsonb_typeof(input->'period') is distinct from 'string'
  or jsonb_typeof(input->'offset') is distinct from 'number' or jsonb_typeof(input->'page') is distinct from 'number' then
  raise exception using errcode='22023',message='Invalid ranking request.';end if;
 periods_ago:=(input->>'offset')::numeric; page_number:=(input->>'page')::numeric;
 if periods_ago<0 or periods_ago>1200 or periods_ago<>trunc(periods_ago) or page_number<0 or page_number>4999 or page_number<>trunc(page_number) then
  raise exception using errcode='22023',message='Invalid ranking request.';end if;
 return private.project_rankings(input->>'period',periods_ago::integer,page_number::integer,clock_timestamp());
end;$$;
grant execute on function public.get_project_rankings(jsonb) to anon,authenticated;
commit;
