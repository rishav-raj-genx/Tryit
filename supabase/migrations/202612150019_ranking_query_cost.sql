-- Recovery: forward-fix, or restore M15 predicates and M18 read definitions in a new
-- migration before removing batch helpers. Retain all facts, roles, holds and audit.
-- Batch equivalents of the existing central predicates, without cached eligibility.
begin;
create function private.eligible_accounts(targets uuid[])
returns table(auth_user_id uuid,github_id text)language sql stable security definer set search_path='' as $$
 with accounts as materialized(select a.auth_user_id,a.github_id,p.github_username
 from private.accounts a join public.profiles p on p.github_id=a.github_id
 where a.status='active' and (targets is null or a.auth_user_id=any(targets))),
 -- One-row maps avoid quadratic generic-plan joins over materialized identity sets.
 identity_counts as materialized(select jsonb_object_agg(user_id::text,identities)as counts from
 (select i.user_id,count(*)as identities from auth.identities i join accounts a on a.auth_user_id=i.user_id group by i.user_id)c),
 names as materialized(select lower(github_username)as username from accounts),
 collisions as materialized(select jsonb_object_agg(username,providers)as counts from
 (select lower(i.identity_data->>'user_name')as username,count(distinct i.provider_id)as providers
 from auth.identities i join names n on n.username=lower(i.identity_data->>'user_name')where i.provider='github'group by lower(i.identity_data->>'user_name'))c)
 select a.auth_user_id,a.github_id from accounts a cross join identity_counts c cross join collisions names
 join auth.users u on u.id=a.auth_user_id join auth.identities i on i.user_id=a.auth_user_id
 where c.counts->>a.auth_user_id::text='1'and names.counts->>lower(a.github_username)='1'
 and i.provider='github'and i.provider_id=a.github_id and i.identity_data->>'sub'=a.github_id and i.identity_data->>'user_name'=a.github_username
 and u.deleted_at is null and not coalesce(u.is_anonymous,false)and(u.banned_until is null or u.banned_until<=now())
 and private.moderation_level('account',a.auth_user_id)='visible'
 and not exists(select 1 from private.account_closures x where x.github_hash=private.identity_hash(a.github_id));
$$;
create or replace function private.account_eligible(actor uuid)returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.eligible_accounts(array[actor]));
$$;
create function private.eligible_projects(targets uuid[])returns setof private.projects
language sql stable security definer set search_path='' as $$
 with candidates as materialized(select p.* from private.projects p where p.state='published'and p.visibility='visible'and(targets is null or p.id=any(targets))),
 makers as materialized(select *from private.eligible_accounts((select coalesce(array_agg(distinct owner_id),'{}'::uuid[])from candidates)))
 select p.*from candidates p join makers m on m.auth_user_id=p.owner_id and m.github_id=p.maker_github_id
 where private.content_visibility('project',p.id,p.moderation_base_visibility)='visible';
$$;
create or replace function private.project_eligible(project uuid)returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.eligible_projects(array[project]));
$$;
create or replace function private.ranking_supporters(start_at timestamptz,end_at timestamptz,as_of timestamptz,maker uuid default null)
returns table(project_id uuid,voter_id uuid)language sql stable security definer set search_path='' as $$
 with ids as materialized(select p.id from private.projects p where p.first_published_at>=start_at and p.first_published_at<end_at and p.first_published_at<=as_of and(maker is null or p.owner_id=maker)),
 projects as materialized(select p.id,p.owner_id from private.eligible_projects((select coalesce(array_agg(id),'{}'::uuid[])from ids))p),
 intervals as materialized(select v.project_id,v.voter_id from private.vote_intervals v join projects p on p.id=v.project_id
 where v.voter_id<>p.owner_id and not v.invalidated and case when end_at<=as_of then v.cast_at<end_at and(v.removed_at is null or v.removed_at>=end_at)
 else v.cast_at<=as_of and(v.removed_at is null or v.removed_at>as_of)end),
 -- Materialize distinct identities before applying the trusted account predicate.
 candidates as materialized(select distinct voter_id from intervals),
 eligible as materialized(select auth_user_id from private.eligible_accounts((select coalesce(array_agg(voter_id),'{}'::uuid[])from candidates)))
 select distinct i.project_id,i.voter_id from intervals i join eligible e on e.auth_user_id=i.voter_id;
$$;
create or replace function private.ranked_period_projects(start_at timestamptz,end_at timestamptz,as_of timestamptz)
returns table(rank bigint,votes bigint,project_id uuid,maker_id uuid,first_published_at timestamptz,title text,tagline text,maker_github_id text,maker_github_username text,maker_display_name text)
language sql stable security definer set search_path='' as $$
 with scores as(select s.project_id,count(*)as votes from private.ranking_supporters(start_at,end_at,as_of)s group by s.project_id)
 select row_number()over(order by s.votes desc,p.first_published_at,p.id),s.votes,p.id,p.owner_id,p.first_published_at,p.title,p.tagline,u.github_id,u.github_username,u.display_name
 from scores s join private.projects p on p.id=s.project_id join public.profiles u on u.github_id=p.maker_github_id;
$$;

create function private.eligible_comments(targets uuid[])returns setof private.comments
language sql stable security definer set search_path='' as $$
 with candidates as materialized(select c.*from private.comments c where c.state='visible'and c.visibility='visible'and(targets is null or c.id=any(targets))and private.content_visibility('comment',c.id,c.moderation_base_visibility)='visible'),
 roots as materialized(select distinct r.id,r.author_id,r.project_id from private.comments r join candidates c on c.parent_id=r.id and c.project_id=r.project_id
 where r.parent_id is null and r.state='visible'and r.visibility='visible'and private.content_visibility('comment',r.id,r.moderation_base_visibility)='visible'),
 authors as materialized(select auth_user_id from private.eligible_accounts(array(select author_id from candidates union select author_id from roots))),
 projects as materialized(select id from private.eligible_projects(array(select distinct project_id from candidates)))
 select c.*from candidates c join authors a on a.auth_user_id=c.author_id join projects p on p.id=c.project_id
 where c.parent_id is null or exists(select 1 from roots r join authors root_author on root_author.auth_user_id=r.author_id where r.id=c.parent_id and r.project_id=c.project_id);
$$;
create or replace function private.comment_eligible(comment uuid)returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.eligible_comments(array[comment]));
$$;
create or replace function private.lifetime_recognition(maker uuid,as_of timestamptz) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare activation timestamptz;days bigint;stats jsonb;green jsonb;gold jsonb;tier text;
begin
 if not private.account_eligible(maker) then return null;end if;
 select activated_at into activation from private.accounts where auth_user_id=maker;
 days:=greatest(0,floor(extract(epoch from(as_of-activation))/86400)::bigint);
 with projects as materialized(select p.id as project_id,p.first_published_at from private.eligible_projects(array(select id from private.projects where owner_id=maker and first_published_at<=as_of))p),
 supporters as materialized(select s.* from private.ranking_supporters('-infinity','infinity',as_of,maker)s join projects p using(project_id)),
 feedback as materialized(select c.project_id,count(distinct c.author_id)as authors from private.eligible_comments(array(select c.id from private.comments c join projects p on p.project_id=c.project_id where c.author_id<>maker and c.created_at<=as_of))c group by c.project_id),
 facts as materialized(select p.*,(select count(*)from supporters s where s.project_id=p.project_id)as votes,coalesce(f.authors,0)as feedback from projects p left join feedback f using(project_id)),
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

create or replace function private.maker_recognition(github text,page integer,as_of timestamptz,actor uuid)returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare maker uuid;lifetime jsonb;result jsonb;
begin
 if github is null or github!~'^[1-9][0-9]{0,19}$'or page is null or page<0 or page>4999 then raise exception using errcode='22023',message='Invalid recognition request.';end if;
 select auth_user_id into maker from private.accounts where github_id=github and private.account_eligible(auth_user_id);
 if maker is null then return null;end if;
 lifetime:=private.lifetime_recognition(maker,as_of);
 with projects as materialized(select p.first_published_at from private.eligible_projects(array(select id from private.projects where owner_id=maker and first_published_at<=as_of))p),
 periods as materialized(select distinct kind,date_trunc(kind,p.first_published_at at time zone 'Asia/Kolkata')as local_start from projects p cross join(values('week'),('month'),('year'))k(kind)),
 closed as materialized(select *from periods where(local_start+case kind when 'week'then interval '7 days'when 'month'then interval '1 month'else interval '1 year'end)at time zone 'Asia/Kolkata'<=as_of),
 awards as materialized(select private.period_award(kind,local_start at time zone 'Asia/Kolkata',
 (local_start+case kind when 'week'then interval '7 days'when 'month'then interval '1 month'else interval '1 year'end)at time zone 'Asia/Kolkata',as_of)as award from closed),
 earned as materialized(select award from awards where award is not null and exists(select 1 from private.projects p where p.id=(award->>'projectId')::uuid and p.owner_id=maker)),
 visible as(select award from earned order by(award->>'endsAt')::timestamptz desc,award->>'type',award->>'projectId' limit 10 offset page*10)
 select jsonb_build_object('githubId',github,'asOf',as_of,'tier',lifetime->>'tier','progress',case when actor=maker then lifetime->'progress'else null end,'page',page,
 'totalAwards',(select count(*)from earned),'nextPage',case when(select count(*)from earned)>(page+1)*10 and page<4999 then page+1 else null end,
 'awards',coalesce((select jsonb_agg(award order by(award->>'endsAt')::timestamptz desc,award->>'type',award->>'projectId')from visible),'[]'))into result;
 return result;
end;$$;
commit;
