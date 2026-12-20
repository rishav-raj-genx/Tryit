-- Recovery: revoke ranking/recognition reads and forward-fix. Preserve original publications,
-- vote intervals, feedback, independent restrictions, closure records and private audit.
begin;
create function private.ranking_window(period text, periods_ago integer, page integer, as_of timestamptz)
returns jsonb language plpgsql immutable set search_path='' as $$
declare local_start timestamp;start_at timestamptz;end_at timestamptz;
begin
 if period is null or period not in ('week','month','year') or periods_ago is null or periods_ago<0 or periods_ago>1200
  or page is null or page<0 or page>4999 or as_of is null or not isfinite(as_of) then
  raise exception using errcode='22023',message='Invalid ranking request.';end if;
 local_start:=date_trunc(period,as_of at time zone 'Asia/Kolkata')-periods_ago*case period when 'week' then interval '7 days' when 'month' then interval '1 month' else interval '1 year' end;
 start_at:=local_start at time zone 'Asia/Kolkata';
 end_at:=(local_start+case period when 'week' then interval '7 days' when 'month' then interval '1 month' else interval '1 year' end) at time zone 'Asia/Kolkata';
 return jsonb_build_object('kind',period,'offset',periods_ago,'startsAt',start_at,'endsAt',end_at,'closed',end_at<=as_of,
  'previous',case when periods_ago<1200 then periods_ago+1 else null end,'next',case when periods_ago>0 then periods_ago-1 else null end);
end;$$;
create function private.ranking_supporters(start_at timestamptz,end_at timestamptz,as_of timestamptz,maker uuid default null)
returns table(project_id uuid,voter_id uuid) language sql stable security definer set search_path='' as $$
 with projects as materialized(select p.id,p.owner_id from private.projects p
 where p.first_published_at>=start_at and p.first_published_at<end_at and p.first_published_at<=as_of
 and (maker is null or p.owner_id=maker) and private.project_eligible(p.id)),
 intervals as materialized(select v.project_id,v.voter_id from private.vote_intervals v join projects p on p.id=v.project_id
 where v.voter_id<>p.owner_id and not v.invalidated
 and case when end_at<=as_of then v.cast_at<end_at and (v.removed_at is null or v.removed_at>=end_at)
 else v.cast_at<=as_of and (v.removed_at is null or v.removed_at>as_of) end),
 candidates as(select distinct voter_id from intervals),
 eligible as materialized(select voter_id from candidates where private.eligible_engagement_account(voter_id))
 select distinct i.project_id,i.voter_id from intervals i join eligible using(voter_id);
$$;
create function private.ranked_period_projects(start_at timestamptz,end_at timestamptz,as_of timestamptz)
returns table(rank bigint,votes bigint,project_id uuid,maker_id uuid,first_published_at timestamptz,title text,tagline text,maker_github_id text,maker_github_username text,maker_display_name text)
language sql stable security definer set search_path='' as $$
 with scores as(select s.project_id,count(*) as votes from private.ranking_supporters(start_at,end_at,as_of)s group by s.project_id)
 select row_number()over(order by s.votes desc,p.first_published_at,p.project_id),s.votes,p.project_id,owned.owner_id,
 p.first_published_at,p.title,p.tagline,p.maker_github_id,p.maker_github_username,p.maker_display_name
 from scores s join public.project_listings p using(project_id) join private.projects owned on owned.id=p.project_id;
$$;
create function private.ranked_project_json(rank bigint,votes bigint,project_id uuid,title text,tagline text,published_at timestamptz,github_id text,username text,display_name text)
returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('rank',rank,'votes',votes,'projectId',project_id,'title',title,'tagline',tagline,'firstPublishedAt',published_at,
 'makerGithubId',github_id,'makerGithubUsername',username,'makerDisplayName',display_name);
$$;
create function private.winner_award(period text,start_at timestamptz,end_at timestamptz,as_of timestamptz,winner jsonb,total bigint)
returns jsonb language sql immutable set search_path='' as $$
 select case when end_at<=as_of and total>=5 and (winner->>'votes')::bigint>=case period when 'week' then 10 when 'month' then 25 when 'year' then 50 else null end
 then jsonb_build_object('type',period,'startsAt',start_at,'endsAt',end_at,'projectId',winner->>'projectId','title',winner->>'title','votes',(winner->>'votes')::bigint,'scoredProjects',total) else null end;
$$;
create function private.period_award(period text,start_at timestamptz,end_at timestamptz,as_of timestamptz)
returns jsonb language sql stable security definer set search_path='' as $$
 with ranked as materialized(select * from private.ranked_period_projects(start_at,end_at,as_of))
 select private.winner_award(period,start_at,end_at,as_of,(select jsonb_build_object('projectId',project_id,'title',title,'votes',votes)from ranked where rank=1),(select count(*)from ranked));
$$;
create or replace function private.project_rankings(period text,periods_ago integer,page integer,as_of timestamptz)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare period_window jsonb;start_at timestamptz;end_at timestamptz;result jsonb;
begin
 period_window:=private.ranking_window(period,periods_ago,page,as_of);start_at:=(period_window->>'startsAt')::timestamptz;end_at:=(period_window->>'endsAt')::timestamptz;
 with ranked as materialized(select * from private.ranked_period_projects(start_at,end_at,as_of)),
 projected as materialized(select rank,private.ranked_project_json(rank,votes,project_id,title,tagline,first_published_at,maker_github_id,maker_github_username,maker_display_name)as row from ranked),
 visible as(select * from projected order by rank limit 20 offset page*20)
 select jsonb_build_object('scoringVersion',1,'asOf',as_of,'timeZone','Asia/Kolkata','period',period_window,'page',page,
 'total',(select count(*)from ranked),'winner',(select row from projected where rank=1),
 'nextPage',case when(select count(*)from ranked)>(page+1)*20 and page<4999 then page+1 else null end,
 'projects',coalesce((select jsonb_agg(row order by rank)from visible),'[]'))into result;
 return result||jsonb_build_object('award',private.winner_award(period,start_at,end_at,as_of,result->'winner',(result->>'total')::bigint));
end;$$;

create function private.lifetime_recognition(maker uuid,as_of timestamptz) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare activation timestamptz;days bigint;stats jsonb;green jsonb;gold jsonb;tier text;
begin
 if not private.account_eligible(maker) then return null;end if;
 select activated_at into activation from private.accounts where auth_user_id=maker;
 days:=greatest(0,floor(extract(epoch from(as_of-activation))/86400)::bigint);
 with projects as materialized(select p.id as project_id,p.first_published_at from private.projects p where p.owner_id=maker and p.first_published_at<=as_of and private.project_eligible(p.id)),
 supporters as materialized(select s.* from private.ranking_supporters('-infinity','infinity',as_of,maker)s join projects p using(project_id)),
 facts as(select p.*,(select count(*)from supporters s where s.project_id=p.project_id)as votes,
 (select count(distinct c.author_id)from private.comments c where c.project_id=p.project_id and c.author_id<>maker and c.created_at<=as_of and private.comment_eligible(c.id))as feedback from projects p),
 thresholds(name,minimum_days,required_projects,votes_each,feedback_each,required_supporters,required_months)as(values('green',60,3,15,3,40,2),('gold',180,5,40,8,150,4)),
 qualifying as(select t.name,f.* from thresholds t join facts f on f.votes>=t.votes_each and f.feedback>=t.feedback_each)
 select jsonb_object_agg(t.name,jsonb_build_object('minimumDays',minimum_days,'requiredProjects',required_projects,'votesEach',votes_each,'feedbackEach',feedback_each,'requiredSupporters',required_supporters,'requiredMonths',required_months,
 'projects',(select count(*)from qualifying q where q.name=t.name),
 'months',(select count(distinct date_trunc('month',q.first_published_at at time zone 'Asia/Kolkata'))from qualifying q where q.name=t.name),
 'supporters',(select count(distinct s.voter_id)from supporters s join qualifying q using(project_id)where q.name=t.name))) into stats from thresholds t;
 green:=stats->'green';gold:=stats->'gold';
 tier:=case when days>=180 and (gold->>'projects')::bigint>=5 and (gold->>'supporters')::bigint>=150 and (gold->>'months')::bigint>=4 then 'gold'
 when days>=60 and (green->>'projects')::bigint>=3 and (green->>'supporters')::bigint>=40 and (green->>'months')::bigint>=2 then 'green' else 'purple' end;
 return jsonb_build_object('tier',tier,'progress',jsonb_build_object('days',days,'green',green,'gold',gold));
end;$$;

create function private.maker_rankings(period text,periods_ago integer,page integer,as_of timestamptz)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare period_window jsonb;start_at timestamptz;end_at timestamptz;result jsonb;
begin
 period_window:=private.ranking_window(period,periods_ago,page,as_of);start_at:=(period_window->>'startsAt')::timestamptz;end_at:=(period_window->>'endsAt')::timestamptz;
 with projects as materialized(select p.*,row_number()over(partition by maker_id order by rank)as maker_project_order from private.ranked_period_projects(start_at,end_at,as_of)p),
 chosen as materialized(select * from projects where maker_project_order<=5),
 supporters as materialized(select * from private.ranking_supporters(start_at,end_at,as_of)),
 facts as(select p.maker_id,p.maker_github_id,p.maker_github_username,p.maker_display_name,min(p.first_published_at)as first_published_at,
 count(*)filter(where votes>=5)as five_support_projects,
 (select count(distinct s.voter_id)from supporters s join chosen c using(project_id)where c.maker_id=p.maker_id)as supporters,
 jsonb_agg(jsonb_build_object('projectId',project_id,'title',title,'votes',votes)order by rank)as projects
 from chosen p group by p.maker_id,p.maker_github_id,p.maker_github_username,p.maker_display_name),
 ranked as materialized(select row_number()over(order by supporters desc,five_support_projects desc,first_published_at,maker_id)as rank,* from facts where supporters>0),
 visible as(select * from ranked order by rank limit 20 offset page*20)
 select jsonb_build_object('scoringVersion',1,'asOf',as_of,'timeZone','Asia/Kolkata','period',period_window,'page',page,
 'total',(select count(*)from ranked),'nextPage',case when(select count(*)from ranked)>(page+1)*20 and page<4999 then page+1 else null end,
 'makers',coalesce((select jsonb_agg(jsonb_build_object('rank',rank,'supporters',supporters,'fiveSupportProjects',five_support_projects,'firstPublishedAt',first_published_at,'makerGithubId',maker_github_id,
 'makerGithubUsername',maker_github_username,'makerDisplayName',maker_display_name,'projects',projects,'tier',private.lifetime_recognition(maker_id,as_of)->>'tier')order by rank)from visible),'[]'))into result;
 return result;
end;$$;
create function public.get_maker_rankings(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare ago numeric;page_number numeric;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if jsonb_typeof(input)is distinct from 'object' or not(input?&array['period','offset','page'])or(select count(*)from jsonb_object_keys(input))<>3
 or jsonb_typeof(input->'period')is distinct from 'string' or jsonb_typeof(input->'offset')is distinct from 'number' or jsonb_typeof(input->'page')is distinct from 'number' then raise exception using errcode='22023',message='Invalid ranking request.';end if;
 ago:=(input->>'offset')::numeric;page_number:=(input->>'page')::numeric;
 if ago<0 or ago>1200 or ago<>trunc(ago)or page_number<0 or page_number>4999 or page_number<>trunc(page_number)then raise exception using errcode='22023',message='Invalid ranking request.';end if;
 return private.maker_rankings(input->>'period',ago::integer,page_number::integer,clock_timestamp());
end;$$;
grant execute on function public.get_maker_rankings(jsonb) to anon,authenticated;

create function private.maker_recognition(github text,page integer,as_of timestamptz,actor uuid)returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare maker uuid;lifetime jsonb;result jsonb;
begin
 if github is null or github!~'^[1-9][0-9]{0,19}$'or page is null or page<0 or page>4999 then raise exception using errcode='22023',message='Invalid recognition request.';end if;
 select auth_user_id into maker from private.accounts where github_id=github and private.account_eligible(auth_user_id);
 if maker is null then return null;end if;
 lifetime:=private.lifetime_recognition(maker,as_of);
 with periods as materialized(select distinct kind,date_trunc(kind,p.first_published_at at time zone 'Asia/Kolkata')as local_start
 from public.project_listings p join private.projects own on own.id=p.project_id cross join(values('week'),('month'),('year'))k(kind)where own.owner_id=maker and p.first_published_at<=as_of),
 awards as materialized(select private.period_award(kind,local_start at time zone 'Asia/Kolkata',
 (local_start+case kind when 'week'then interval '7 days'when 'month'then interval '1 month'else interval '1 year'end)at time zone 'Asia/Kolkata',as_of)as award from periods),
 earned as materialized(select award from awards where award is not null and exists(select 1 from private.projects p where p.id=(award->>'projectId')::uuid and p.owner_id=maker)),
 visible as(select award from earned order by(award->>'endsAt')::timestamptz desc,award->>'type',award->>'projectId' limit 10 offset page*10)
 select jsonb_build_object('githubId',github,'asOf',as_of,'tier',lifetime->>'tier','progress',case when actor=maker then lifetime->'progress'else null end,'page',page,
 'totalAwards',(select count(*)from earned),'nextPage',case when(select count(*)from earned)>(page+1)*10 and page<4999 then page+1 else null end,
 'awards',coalesce((select jsonb_agg(award order by(award->>'endsAt')::timestamptz desc,award->>'type',award->>'projectId')from visible),'[]'))into result;
 return result;
end;$$;
create function public.get_maker_recognition(input jsonb)returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;page_number numeric;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if jsonb_typeof(input)is distinct from 'object'or not(input?&array['githubId','page'])or(select count(*)from jsonb_object_keys(input))<>2
 or jsonb_typeof(input->'githubId')is distinct from 'string'or jsonb_typeof(input->'page')is distinct from 'number'then raise exception using errcode='22023',message='Invalid recognition request.';end if;
 page_number:=(input->>'page')::numeric;
 if page_number<0 or page_number>4999 or page_number<>trunc(page_number)then raise exception using errcode='22023',message='Invalid recognition request.';end if;
 if auth.uid()is not null then actor:=private.require_active_member();end if;
 return private.maker_recognition(input->>'githubId',page_number::integer,clock_timestamp(),actor);
end;$$;
grant execute on function public.get_maker_recognition(jsonb)to anon,authenticated;
commit;
