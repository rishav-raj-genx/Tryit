-- Recovery: revoke report admission if unsafe; forward-fix private cases/receipts. Never drop populated reports.
-- Reports do not change project/comment/account visibility. Enforcement is introduced separately in 6C.
begin;
create table private.report_cases (
 id uuid primary key default gen_random_uuid(),
 target_type text not null check(target_type in ('project','comment','account')), target_id uuid not null,
 reporter_id uuid references private.accounts(auth_user_id), report_key bytea,
 category text not null check(category in ('harmful_link','impersonation','harassment','privacy_leak','spam','suspected_unlawful','rights')),
 context text not null check(char_length(context)<=500),
 severity text not null check(severity in ('urgent','high','normal')),
 status text not null default 'open' check(status in ('open','in_review','actioned','dismissed','duplicate')),
 direct boolean not null default false, revision integer not null default 0 check(revision>=0),
 created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp()
);
create unique index report_unresolved on private.report_cases(report_key,target_type,target_id,category) where report_key is not null and status in ('open','in_review');
create index report_queue_page on private.report_cases(created_at desc,id desc);
create index report_queue_filter on private.report_cases(status,severity,created_at desc,id desc);
create table private.report_receipts (
 request_id uuid primary key, subject_key bytea not null, payload_hash bytea not null,
 case_id uuid not null references private.report_cases(id), created_at timestamptz not null default clock_timestamp()
);
create index report_receipt_rate on private.report_receipts(subject_key,created_at);
create table private.safety_budget (hour timestamptz primary key, admitted integer not null check(admitted between 0 and 100));
alter table private.report_cases enable row level security;
alter table private.report_receipts enable row level security;
alter table private.safety_budget enable row level security;
revoke all on private.report_cases,private.report_receipts,private.safety_budget from public,anon,authenticated,service_role;

create function private.report_input(input jsonb,account_target boolean default false) returns jsonb language plpgsql set search_path='' as $$
declare clean text;
begin
 if jsonb_typeof(input) is distinct from 'object' or (select count(*) from jsonb_object_keys(input))<>5 or not(input ?& array['requestId','targetType','targetId','category','context'])
  or jsonb_typeof(input->'requestId') is distinct from 'string' or coalesce(input->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  or jsonb_typeof(input->'targetId') is distinct from 'string' or coalesce(input->>'targetId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  or coalesce(input->>'targetType','') not in ('project','comment','account') or (input->>'targetType'='account' and not account_target)
  or coalesce(input->>'category','') not in ('harmful_link','impersonation','harassment','privacy_leak','spam','suspected_unlawful','rights')
  or jsonb_typeof(input->'context') is distinct from 'string' then raise exception using errcode='22023',message='Invalid report fields.';end if;
 clean:=btrim(replace(replace(input->>'context',E'\r\n',E'\n'),E'\r',E'\n'));
 if char_length(clean)>500 or regexp_replace(clean,E'[\n\t]','','g') ~ '[[:cntrl:]]' then raise exception using errcode='22023',message='Report context must be plain text up to 500 characters.';end if;
 return input||jsonb_build_object('context',clean,'requestId',(input->>'requestId')::uuid,'targetId',(input->>'targetId')::uuid);
end;$$;
create function private.report_severity(category text) returns text language sql immutable set search_path='' as $$
 select case when category in ('harmful_link','privacy_leak') then 'urgent' when category='spam' then 'normal' else 'high' end;
$$;
create function private.record_report(input jsonb,subject bytea,reporter uuid,safety boolean default false,direct_action boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare old private.report_receipts%rowtype; chosen uuid;digest bytea:=sha256(convert_to(input::text,'UTF8'));rid uuid:=(input->>'requestId')::uuid;received timestamptz;budget integer;
begin
 perform pg_advisory_xact_lock(hashtextextended('tryit:report:'||encode(subject,'hex'),0));
 perform pg_advisory_xact_lock(hashtextextended('tryit:reports:capacity',0));
 select * into old from private.report_receipts where request_id=rid;
 if found then
  if old.subject_key<>subject or old.payload_hash<>digest then raise exception using errcode='40001',message='This report request identifier is already used.';end if;
  return jsonb_build_object('receiptId',old.request_id,'receivedAt',old.created_at);
 end if;
 delete from private.report_receipts where created_at<clock_timestamp()-interval '24 hours';
 if (select count(*) from private.report_receipts where subject_key=subject and created_at>clock_timestamp()-interval '1 hour')>=5 then raise exception using errcode='54000',message='Report limit reached. Try again later.';end if;
 if (select count(*) from private.report_receipts)>=50000 or (select count(*) from private.report_cases where status in ('open','in_review'))>=10000 then raise exception using errcode='54000',message='Report capacity reached.';end if;
 if safety then
  perform pg_advisory_xact_lock(hashtextextended('tryit:safety:budget',0));
  delete from private.safety_budget where hour<date_trunc('hour',clock_timestamp())-interval '24 hours';
  insert into private.safety_budget(hour,admitted) values(date_trunc('hour',clock_timestamp()),0) on conflict do nothing;
  select admitted into budget from private.safety_budget where hour=date_trunc('hour',clock_timestamp()) for update;
  if budget>=100 then raise exception using errcode='54000',message='Safety report capacity reached.';end if;
  update private.safety_budget set admitted=admitted+1 where hour=date_trunc('hour',clock_timestamp());
 end if;
 select id into chosen from private.report_cases where report_key=subject and target_type=input->>'targetType' and target_id=(input->>'targetId')::uuid and category=input->>'category' and status in ('open','in_review') for update;
 if chosen is null then
  insert into private.report_cases(target_type,target_id,reporter_id,report_key,category,context,severity,status,direct)
  values(input->>'targetType',(input->>'targetId')::uuid,reporter,subject,input->>'category',input->>'context',private.report_severity(input->>'category'),case when direct_action then 'in_review' else 'open' end,direct_action) returning id into chosen;
 end if;
 insert into private.report_receipts(request_id,subject_key,payload_hash,case_id) values(rid,subject,digest,chosen) returning created_at into received;
 return jsonb_build_object('receiptId',rid,'receivedAt',received);
end;$$;
create function public.submit_report(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();clean jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 perform 1 from auth.users where id=actor for update;perform private.require_active_member();
 clean:=private.report_input(input);
 -- Exact retries survive a subsequent target removal; no new report on an unavailable target.
 if not exists(select 1 from private.report_receipts r where r.request_id=(clean->>'requestId')::uuid and r.subject_key=sha256(convert_to('member:'||actor::text,'UTF8'))) and
  ((clean->>'targetType'='project' and not exists(select 1 from public.project_listings where project_id=(clean->>'targetId')::uuid))
   or (clean->>'targetType'='comment' and not private.comment_visible((clean->>'targetId')::uuid))) then raise exception using errcode='42501',message='This report target is unavailable.';end if;
 return private.record_report(clean,sha256(convert_to('member:'||actor::text,'UTF8')),actor);
end;$$;
grant execute on function public.submit_report(jsonb) to authenticated;
create function public.submit_safety_report(input jsonb,source_key text) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 if auth.role() is distinct from 'service_role' then raise exception using errcode='42501',message='Trusted safety handler required.';end if;
 if source_key is null or source_key !~ '^[a-f0-9]{64}$' then raise exception using errcode='22023',message='Invalid safety source.';end if;
 -- No existence lookup: response reveals no target/account/report state.
 return private.record_report(private.report_input(input),decode(source_key,'hex'),null,true);
end;$$;
grant execute on function public.submit_safety_report(jsonb,text) to service_role;

create function private.case_json(c private.report_cases) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',c.id,'targetType',c.target_type,'targetId',c.target_id,'category',c.category,'context',c.context,'severity',c.severity,'status',c.status,'direct',c.direct,'revision',c.revision,'createdAt',c.created_at);
$$;
create function public.admin_report_queue(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(true);point jsonb;at_time timestamptz;at_id uuid;since_time timestamptz;until_time timestamptz;result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or (select count(*) from jsonb_object_keys(input))<>5 or not(input ?& array['severity','status','since','until','cursor'])
  or (input->'severity'<>'null'::jsonb and coalesce(input->>'severity','') not in ('urgent','high','normal'))
  or (input->'status'<>'null'::jsonb and coalesce(input->>'status','') not in ('open','in_review','actioned','dismissed','duplicate')) then raise exception using errcode='22023',message='Invalid queue filters.';end if;
 if input->'since'<>'null'::jsonb then since_time:=(input->>'since')::timestamptz;end if;
 if input->'until'<>'null'::jsonb then until_time:=(input->>'until')::timestamptz;end if;
 if since_time>until_time then raise exception using errcode='22023',message='Invalid queue period.';end if;
 point:=input->'cursor';
 if point<>'null'::jsonb then
  if jsonb_typeof(point) is distinct from 'object' or (select count(*) from jsonb_object_keys(point))<>2 or not(point ?& array['createdAt','id']) then raise exception using errcode='22023',message='Invalid queue cursor.';end if;
  at_time:=(point->>'createdAt')::timestamptz;at_id:=(point->>'id')::uuid;
  if at_time is null or at_id is null then raise exception using errcode='22023',message='Invalid queue cursor.';end if;
 end if;
 with candidates as(select c.* from private.report_cases c where (input->'severity'='null'::jsonb or c.severity=input->>'severity') and (input->'status'='null'::jsonb or c.status=input->>'status')
  and (since_time is null or c.created_at>=since_time) and (until_time is null or c.created_at<until_time) and (at_time is null or (c.created_at,c.id)<(at_time,at_id)) order by c.created_at desc,c.id desc limit 21),
 page as(select * from candidates order by created_at desc,id desc limit 20)
 select jsonb_build_object('items',coalesce((select jsonb_agg(private.case_json(p) order by p.created_at desc,p.id desc) from page p),'[]'),
 'nextCursor',case when (select count(*) from candidates)>20 then (select jsonb_build_object('createdAt',created_at,'id',id) from page order by created_at,id limit 1) else null end) into result;
 return result;
end;$$;
grant execute on function public.admin_report_queue(jsonb) to authenticated;
create function public.admin_report_target(target_type text,target_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(true);result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 if target_type='project' then select jsonb_build_object('type','project','id',p.id,'revision',p.revision,'state',p.state,'visibility',p.visibility,'text',concat_ws(E'\n',p.title,p.tagline,p.description,p.live_url,p.repository_url),'projectId',p.id) into result from private.projects p where p.id=target_id;
 elsif target_type='comment' then select jsonb_build_object('type','comment','id',c.id,'revision',c.revision,'state',c.state,'visibility',c.visibility,'text',c.body,'projectId',c.project_id) into result from private.comments c where c.id=target_id;
 elsif target_type='account' then select jsonb_build_object('type','account','id',a.auth_user_id,'revision',a.name_revision,'state',a.status,'visibility',case when a.status='active' then 'visible' else 'hidden' end,'text',concat_ws(E'\n',p.display_name,p.github_username,p.github_id),'projectId',null) into result from private.accounts a left join public.profiles p on p.github_id=a.github_id where a.auth_user_id=target_id;
 else raise exception using errcode='22023',message='Invalid lookup type.';end if;
 return result;
end;$$;
grant execute on function public.admin_report_target(text,uuid) to authenticated;
create function public.admin_report_case(case_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(true);c private.report_cases%rowtype;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 select * into c from private.report_cases where id=case_id;
 if not found then return null;end if;
 return jsonb_build_object('case',private.case_json(c),'target',public.admin_report_target(c.target_type,c.target_id));
end;$$;
grant execute on function public.admin_report_case(uuid) to authenticated;
create function public.admin_start_report_review(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member(true);clean jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 perform 1 from auth.users where id=actor for update;perform private.require_active_member(true);
 clean:=private.report_input(input,true);
 if btrim(clean->>'context')='' then raise exception using errcode='22023',message='A reason is required for direct intervention.';end if;
 if public.admin_report_target(clean->>'targetType',(clean->>'targetId')::uuid) is null then raise exception using errcode='42501',message='This intervention target is unavailable.';end if;
 return private.record_report(clean,sha256(convert_to('direct:'||actor::text,'UTF8')),actor,false,true);
end;$$;
grant execute on function public.admin_start_report_review(jsonb) to authenticated;
create function private.reports_account_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from private.report_receipts where subject_key in(sha256(convert_to('member:'||old.auth_user_id::text,'UTF8')),sha256(convert_to('direct:'||old.auth_user_id::text,'UTF8')));
 update private.report_cases set reporter_id=null,report_key=null,context='' where reporter_id=old.auth_user_id or report_key=sha256(convert_to('direct:'||old.auth_user_id::text,'UTF8'));
 return old;
end;$$;
create trigger reports_account_cleanup before delete on private.accounts for each row execute function private.reports_account_cleanup();
commit;
