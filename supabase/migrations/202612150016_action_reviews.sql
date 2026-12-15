-- Recovery: restrict new review writes, preserve existing restrictions and private receipts; forward-fix.
begin;
alter table private.moderation_restrictions add column ended_at timestamptz;
-- Terminal author deletion ends the enforcement retention purpose, never restores the target.
drop trigger refresh_moderation_target on private.moderation_restrictions;
create trigger refresh_moderation_target after insert or update of level,active on private.moderation_restrictions for each row execute function private.refresh_moderation_target();
create function private.end_content_restriction_retention() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.state='deleted' then update private.moderation_restrictions set ended_at=coalesce(ended_at,clock_timestamp()) where target_type=case when tg_table_name='projects' then 'project' else 'comment' end and target_id=new.id;end if;return new;
end;$$;
create trigger end_content_restriction_retention after update on private.projects for each row execute function private.end_content_restriction_retention();
create trigger end_content_restriction_retention after update on private.comments for each row execute function private.end_content_restriction_retention();
create function private.end_account_restriction_retention() returns trigger language plpgsql security definer set search_path='' as $$
begin update private.moderation_restrictions set ended_at=coalesce(ended_at,clock_timestamp()) where target_type='account' and target_id=old.auth_user_id;return old;end;$$;
create trigger end_account_restriction_retention before delete on private.accounts for each row execute function private.end_account_restriction_retention();
update private.moderation_restrictions r set ended_at=clock_timestamp() where r.target_type='account' and not exists(select 1 from private.accounts a where a.auth_user_id=r.target_id)
 or r.target_type='project' and exists(select 1 from private.projects p where p.id=r.target_id and p.state='deleted')
 or r.target_type='comment' and exists(select 1 from private.comments c where c.id=r.target_id and c.state='deleted');
create table private.action_notices(
 id uuid primary key default gen_random_uuid(), event_id uuid not null unique references private.moderation_events(id) on delete cascade,
 recipient_id uuid not null references auth.users(id) on delete cascade, created_at timestamptz not null default clock_timestamp()
);
create index action_notice_recipient on private.action_notices(recipient_id,created_at desc,id desc);
create table private.action_reviews(
 id uuid primary key, notice_id uuid not null unique references private.action_notices(id) on delete cascade,
 recipient_id uuid not null references auth.users(id) on delete cascade,
 note text not null check(char_length(btrim(note)) between 1 and 1000),
 state text not null default 'open' check(state in('open','responded')),revision integer not null default 0 check(revision>=0),
 response text not null default '' check(char_length(response)<=500),reviewer_id uuid, response_id uuid unique,
 created_at timestamptz not null default clock_timestamp(), responded_at timestamptz,
 check((state='open' and response='' and responded_at is null and response_id is null) or (state='responded' and char_length(btrim(response))>0 and responded_at is not null and response_id is not null))
);
create index action_review_queue on private.action_reviews(created_at,id) where state='open';
create table private.retention_holds(
 id uuid primary key default gen_random_uuid(),case_id uuid not null references private.report_cases(id),
 basis text not null check(char_length(btrim(basis)) between 1 and 500),
 expires_at timestamptz not null,review_at timestamptz not null,created_at timestamptz not null default clock_timestamp(),
 check(review_at<=expires_at and expires_at>created_at and expires_at<=created_at+interval '365 days')
);
create index retention_hold_case on private.retention_holds(case_id,expires_at);
alter table private.action_notices enable row level security;
alter table private.action_reviews enable row level security;
alter table private.retention_holds enable row level security;
revoke all on private.action_notices,private.action_reviews,private.retention_holds from public,anon,authenticated,service_role;
create function private.deliver_action_notice() returns trigger language plpgsql security definer set search_path='' as $$
declare recipient uuid;
begin
 if new.action='dismiss' then return new;end if;
 if new.target_type='project' then select owner_id into recipient from private.projects where id=new.target_id;
 elsif new.target_type='comment' then select author_id into recipient from private.comments where id=new.target_id;
 else recipient:=new.target_id;end if;
 if exists(select 1 from auth.users where id=recipient) then insert into private.action_notices(event_id,recipient_id,created_at) values(new.id,recipient,new.created_at);end if;
 return new;
end;$$;
create trigger deliver_action_notice after insert on private.moderation_events for each row execute function private.deliver_action_notice();
-- Backfill only the currently existing recipient, never resurrect a closed account or expose internal reasons.
insert into private.action_notices(event_id,recipient_id,created_at)
 select e.id,case e.target_type when 'project' then p.owner_id when 'comment' then c.author_id else e.target_id end,e.created_at
 from private.moderation_events e left join private.projects p on e.target_type='project' and p.id=e.target_id
 left join private.comments c on e.target_type='comment' and c.id=e.target_id
 join auth.users u on u.id=case e.target_type when 'project' then p.owner_id when 'comment' then c.author_id else e.target_id end
 where e.action<>'dismiss' and e.created_at>clock_timestamp()-interval '180 days' on conflict(event_id) do nothing;
create function private.action_notice_json(notice private.action_notices) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',notice.id,'action',e.action,'targetType',e.target_type,'targetId',e.target_id,'reasonCode',e.reason_code,'createdAt',notice.created_at,
 'review',(select jsonb_build_object('id',r.id,'note',r.note,'state',r.state,'revision',r.revision,'response',r.response,'createdAt',r.created_at,'respondedAt',r.responded_at) from private.action_reviews r where r.notice_id=notice.id))
 from private.moderation_events e where e.id=notice.event_id;
$$;
create function public.list_action_notices(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;point timestamptz;point_id uuid;result jsonb;
begin
 select user_id into actor from private.github_identity();
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or not(input ? 'cursor') or (select count(*) from jsonb_object_keys(input))<>1 then raise exception using errcode='22023',message='Invalid notice cursor.';end if;
 if input->'cursor'<>'null'::jsonb then
  if jsonb_typeof(input->'cursor') is distinct from 'object' or not(input->'cursor' ?& array['createdAt','id']) or (select count(*) from jsonb_object_keys(input->'cursor'))<>2 then raise exception using errcode='22023',message='Invalid notice cursor.';end if;
  point:=(input->'cursor'->>'createdAt')::timestamptz;point_id:=(input->'cursor'->>'id')::uuid;
  if point is null or point_id is null then raise exception using errcode='22023',message='Invalid notice cursor.';end if;
 end if;
 select jsonb_build_object('items',coalesce(jsonb_agg(private.action_notice_json(n) order by n.created_at desc,n.id desc),'[]'::jsonb),
 'nextCursor',case when count(*)=20 then (select jsonb_build_object('createdAt',last.created_at,'id',last.id) from private.action_notices last where last.recipient_id=actor and last.created_at>clock_timestamp()-interval '180 days' and (point is null or (last.created_at,last.id)<(point,point_id)) order by last.created_at desc,last.id desc offset 19 limit 1) else null end) into result
 from(select * from private.action_notices n where n.recipient_id=actor and n.created_at>clock_timestamp()-interval '180 days' and (point is null or (n.created_at,n.id)<(point,point_id)) order by n.created_at desc,n.id desc limit 20)n;
 return result;
end;$$;
create function public.request_action_review(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;key uuid;notice uuid;note_text text;existing private.action_reviews%rowtype;
begin
 select user_id into actor from private.github_identity();
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['requestId','noticeId','note']) or (select count(*) from jsonb_object_keys(input))<>3
 or jsonb_typeof(input->'note') is distinct from 'string' then raise exception using errcode='22023',message='Invalid review request.';end if;
 key:=(input->>'requestId')::uuid;notice:=(input->>'noticeId')::uuid;note_text:=btrim(input->>'note');
 if key is null or notice is null or char_length(note_text) not between 1 and 1000 or regexp_replace(note_text,E'[\n\r\t]','','g') ~ '[[:cntrl:]]' then raise exception using errcode='22023',message='Use a plain-text note of 1–1000 characters.';end if;
 perform 1 from auth.users where id=actor for update;perform 1 from private.github_identity();
 if not exists(select 1 from private.action_notices where id=notice and recipient_id=actor and created_at>clock_timestamp()-interval '180 days') then raise exception using errcode='42501',message='This action notice is unavailable.';end if;
 select * into existing from private.action_reviews where id=key;
 if found then
  if existing.recipient_id<>actor or existing.notice_id<>notice or existing.note<>note_text then raise exception using errcode='40001',message='This request ID is already used.';end if;
 else
  if exists(select 1 from private.action_reviews where notice_id=notice) then raise exception using errcode='40001',message='A review already exists; refresh its receipt.';end if;
  if(select count(*) from private.action_reviews where recipient_id=actor and created_at>clock_timestamp()-interval '1 hour')>=5 then raise exception using errcode='54000',message='Review request limit reached.';end if;
  insert into private.action_reviews(id,notice_id,recipient_id,note) values(key,notice,actor,note_text) returning * into existing;
 end if;
 return jsonb_build_object('receiptId',existing.id,'receivedAt',existing.created_at);
end;$$;
create function public.admin_action_reviews() returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform private.require_active_member(true);perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'noticeId',r.notice_id,'caseId',e.case_id,'action',e.action,'targetType',e.target_type,'targetId',e.target_id,'reasonCode',e.reason_code,'note',r.note,'revision',r.revision,'createdAt',r.created_at) order by r.created_at,r.id)
 from(select * from private.action_reviews where state='open' order by created_at,id limit 20)r join private.action_notices n on n.id=r.notice_id join private.moderation_events e on e.id=n.event_id),'[]'::jsonb);
end;$$;
create function public.respond_action_review(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;recipient uuid;request uuid;correlation uuid;reply text;expected integer;r private.action_reviews%rowtype;
begin
 select user_id into actor from private.github_identity();
 if not exists(select 1 from private.accounts a where a.auth_user_id=actor and a.role='admin' and private.account_eligible(actor)) then raise exception using errcode='42501',message='This action is unavailable for this account.';end if;
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or not(input ?& array['reviewId','responseId','expectedRevision','response','confirmation']) or (select count(*) from jsonb_object_keys(input))<>5
 or input->'confirmation' is distinct from '"REVIEW"'::jsonb or jsonb_typeof(input->'response') is distinct from 'string' or jsonb_typeof(input->'expectedRevision') is distinct from 'number' then raise exception using errcode='22023',message='A confirmed review response is required.';end if;
 request:=(input->>'reviewId')::uuid;correlation:=(input->>'responseId')::uuid;reply:=btrim(input->>'response');
 if request is null or correlation is null or char_length(reply) not between 1 and 500 or regexp_replace(reply,E'[\n\r\t]','','g') ~ '[[:cntrl:]]' or (input->>'expectedRevision')::numeric<>trunc((input->>'expectedRevision')::numeric) then raise exception using errcode='22023',message='Invalid review response.';end if;
 expected:=(input->>'expectedRevision')::integer;
 select recipient_id into recipient from private.action_reviews where id=request;
 perform 1 from auth.users where id in(actor,recipient) order by id for update;perform private.require_active_member(true);
 select * into r from private.action_reviews where id=request for update;
 if not found then raise exception using errcode='42501',message='Review unavailable.';end if;
 if r.response_id=correlation then
  if r.response<>reply or r.reviewer_id<>actor or expected<>r.revision-1 then raise exception using errcode='40001',message='Response ID is already used.';end if;
 elsif r.state<>'open' or r.revision<>expected then raise exception using errcode='40001',message='Review revision changed.';
 else update private.action_reviews set response=reply,state='responded',revision=revision+1,reviewer_id=actor,response_id=correlation,responded_at=clock_timestamp() where id=request;end if;
 return jsonb_build_object('receiptId',request,'receivedAt',r.created_at);
end;$$;
grant execute on function public.list_action_notices(jsonb),public.request_action_review(jsonb),public.admin_action_reviews(),public.respond_action_review(jsonb) to authenticated;
-- Closure erases recipient note/response records via Auth FK; audit is a separate restricted ledger.
create function private.review_actor_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin update private.action_reviews set reviewer_id=null where reviewer_id=old.auth_user_id;return old;end;$$;
create trigger review_actor_cleanup before delete on private.accounts for each row execute function private.review_actor_cleanup();
create function private.operator_hold_case(target uuid,basis text,until_at timestamptz,review_at timestamptz) returns uuid language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
 if session_user not in('postgres','supabase_admin') then raise exception using errcode='42501',message='Trusted database operator required.';end if;
 if basis is null or char_length(btrim(basis)) not between 1 and 500 or until_at is null or review_at is null or until_at<=clock_timestamp() or until_at>clock_timestamp()+interval '365 days' or review_at<=clock_timestamp() or review_at>least(until_at,clock_timestamp()+interval '30 days') then raise exception using errcode='22023',message='A scoped basis, finite expiry and review within 30 days are required.';end if;
 insert into private.retention_holds(case_id,basis,expires_at,review_at) values(target,btrim(basis),until_at,review_at) returning id into result;return result;
end;$$;
create function private.operator_prune_safety_records() returns jsonb language plpgsql security definer set search_path='' as $$
declare removed integer;notices integer;events integer;cases integer;
begin
 if session_user not in('postgres','supabase_admin') then raise exception using errcode='42501',message='Trusted database operator required.';end if;
 -- Serialize with each affected live account/action using its ordinary Auth lock before row deletion.
 perform 1 from auth.users where id in(select recipient_id from private.action_notices where created_at<=clock_timestamp()-interval '180 days') order by id for update;
 delete from private.action_notices n where n.created_at<=clock_timestamp()-interval '180 days' and not exists(select 1 from private.moderation_events e join private.retention_holds h on h.case_id=e.case_id where e.id=n.event_id and h.expires_at>clock_timestamp());get diagnostics notices=row_count;
 delete from private.account_requests where created_at<=clock_timestamp()-interval '180 days';
 delete from private.account_operator_events where created_at<=clock_timestamp()-interval '180 days';
 delete from private.retention_holds where expires_at<=clock_timestamp();
 update private.report_cases c set reporter_id=null,report_key=null,context='' where c.created_at<=clock_timestamp()-interval '180 days' and not exists(select 1 from private.retention_holds h where h.case_id=c.id and h.expires_at>clock_timestamp());
 -- Active causes retain the minimal decision ledger for enforcement; never lift a restriction by pruning.
 delete from private.moderation_events e where e.created_at<=clock_timestamp()-interval '180 days' and not exists(select 1 from private.moderation_restrictions r where r.case_id=e.case_id and ((r.active and r.ended_at is null) or greatest(r.released_at,r.ended_at)>clock_timestamp()-interval '180 days')) and not exists(select 1 from private.retention_holds h where h.case_id=e.case_id and h.expires_at>clock_timestamp());get diagnostics events=row_count;
 delete from private.moderation_restrictions r where ((not r.active and r.released_at<=clock_timestamp()-interval '180 days') or r.ended_at<=clock_timestamp()-interval '180 days') and not exists(select 1 from private.moderation_events e where e.case_id=r.case_id) and not exists(select 1 from private.retention_holds h where h.case_id=r.case_id and h.expires_at>clock_timestamp());
 delete from private.report_receipts where created_at<=clock_timestamp()-interval '24 hours';
 delete from private.safety_budget where hour<date_trunc('hour',clock_timestamp())-interval '24 hours';
 delete from private.report_cases c where c.updated_at<=clock_timestamp()-interval '180 days' and not exists(select 1 from private.moderation_events e where e.case_id=c.id) and not exists(select 1 from private.moderation_restrictions r where r.case_id=c.id) and not exists(select 1 from private.report_receipts r where r.case_id=c.id) and not exists(select 1 from private.retention_holds h where h.case_id=c.id);get diagnostics cases=row_count;
 select count(*) into removed from private.retention_holds where review_at<=clock_timestamp();
 return jsonb_build_object('notices',notices,'events',events,'cases',cases,'overdueHoldReviews',removed);
end;$$;
revoke all on function private.operator_hold_case(uuid,text,timestamptz,timestamptz),private.operator_prune_safety_records() from public,anon,authenticated,service_role,supabase_auth_admin;
-- Keep report/review admission in the same Auth-before-account order as activation and closure.
create or replace function public.submit_report(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;clean jsonb;
begin
 select user_id into actor from private.github_identity();
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 perform 1 from auth.users where id=actor for update;perform private.require_active_member();
 clean:=private.report_input(input);
 -- Exact retries survive a subsequent target removal; no new report on an unavailable target.
 if not exists(select 1 from private.report_receipts r where r.request_id=(clean->>'requestId')::uuid and r.subject_key=sha256(convert_to('member:'||actor::text,'UTF8'))) and
  ((clean->>'targetType'='project' and not exists(select 1 from public.project_listings where project_id=(clean->>'targetId')::uuid))
   or (clean->>'targetType'='comment' and not private.comment_visible((clean->>'targetId')::uuid))) then raise exception using errcode='42501',message='This report target is unavailable.';end if;
 return private.record_report(clean,sha256(convert_to('member:'||actor::text,'UTF8')),actor);
end;$$;
create or replace function public.admin_start_report_review(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;clean jsonb;
begin
 select user_id into actor from private.github_identity();
 perform set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
 perform 1 from auth.users where id=actor for update;perform private.require_active_member(true);
 clean:=private.report_input(input,true);
 if btrim(clean->>'context')='' then raise exception using errcode='22023',message='A reason is required for direct intervention.';end if;
 if public.admin_report_target(clean->>'targetType',(clean->>'targetId')::uuid) is null then raise exception using errcode='42501',message='This intervention target is unavailable.';end if;
 return private.record_report(clean,sha256(convert_to('direct:'||actor::text,'UTF8')),actor,false,true);
end;$$;
commit;
