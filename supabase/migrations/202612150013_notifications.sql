-- Recovery: restrict delivery/read RPCs and forward-fix; preserve private read state and visibility.
-- No backfill: only receipts accepted after this migration deliver notices.
begin;
create table private.notifications (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null references private.comment_events(id),
 recipient_id uuid not null references private.accounts(auth_user_id),
 reasons text[] not null check(cardinality(reasons) between 1 and 3 and reasons <@ array['feedback','reply','mention']),
 created_at timestamptz not null default clock_timestamp(),
 read_at timestamptz check(read_at is null or read_at>=created_at),
 unique(event_id,recipient_id)
);
alter table private.notifications enable row level security;
revoke all on private.notifications from public,anon,authenticated,service_role;
create index notifications_recipient_page on private.notifications(recipient_id,created_at desc,id desc);

create function private.deliver_comment_notices(event uuid) returns void language plpgsql security definer set search_path='' as $$
declare e private.comment_events%rowtype;c private.comments%rowtype;maker uuid;root_author uuid;
begin
 select * into e from private.comment_events where id=event;
 if not found or e.kind='deleted' or e.actor_id is null or not private.eligible_engagement_account(e.actor_id) then return;end if;
 select * into c from private.comments where id=e.comment_id;
 if not found or c.project_id<>e.project_id or c.author_id is distinct from e.actor_id or not private.comment_visible(c.id) then return;end if;
 select owner_id into maker from private.projects where id=c.project_id;
 if c.parent_id is not null then select author_id into root_author from private.comments where id=c.parent_id;end if;
 with candidates as(
  select maker as recipient,'feedback'::text as reason where e.kind='created' and c.parent_id is null
  union select maker,'reply' where e.kind='created' and c.parent_id is not null
  union select root_author,'reply' where e.kind='created' and c.parent_id is not null
  union select m.recipient_id,'mention' from private.comment_event_mentions m where m.event_id=e.id),
 eligible as(select recipient,reason from candidates where recipient is not null and recipient<>e.actor_id and private.eligible_engagement_account(recipient))
 insert into private.notifications(event_id,recipient_id,reasons)
 select e.id,recipient,array_agg(distinct reason order by reason) from eligible group by recipient on conflict(event_id,recipient_id) do nothing;
end;$$;
create function private.comment_receipt_notices() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.event_id is not null then perform private.deliver_comment_notices(new.event_id);end if;
 return new;
end;$$;
create trigger comment_receipt_notices after insert on private.comment_requests for each row execute function private.comment_receipt_notices();

create function private.current_notice_reasons(notice private.notifications) returns text[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(reason order by reason),'{}') from (
 select distinct reason from unnest(notice.reasons) reason
 join private.comment_events e on e.id=notice.event_id
 join private.comments c on c.id=e.comment_id and c.project_id=e.project_id
 join private.projects p on p.id=c.project_id
 where e.kind in ('created','edited') and e.actor_id is not null and e.actor_id is distinct from notice.recipient_id
  and e.actor_id=c.author_id and private.eligible_engagement_account(e.actor_id) and private.eligible_engagement_account(notice.recipient_id)
  and private.comment_visible(c.id)
  and ((reason='feedback' and e.kind='created' and c.parent_id is null and p.owner_id=notice.recipient_id)
   or (reason='reply' and e.kind='created' and c.parent_id is not null and (p.owner_id=notice.recipient_id or exists(select 1 from private.comments root where root.id=c.parent_id and root.author_id=notice.recipient_id)))
   or (reason='mention' and exists(select 1 from private.comment_event_mentions m where m.event_id=e.id and m.recipient_id=notice.recipient_id)
     and exists(select 1 from private.comment_mentions m where m.comment_id=c.id and m.recipient_id=notice.recipient_id and m.active)))) eligible;
$$;
create function private.notice_json(notice private.notifications) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('noticeId',notice.id,'createdAt',notice.created_at,'readAt',notice.read_at,'reasons',private.current_notice_reasons(notice),
  'projectId',p.id,'projectTitle',p.title,'commentId',c.id,'rootId',coalesce(c.parent_id,c.id),
  'actor',jsonb_build_object('displayName',u.display_name,'githubId',u.github_id,'githubUsername',u.github_username))
 from private.comment_events e join private.comments c on c.id=e.comment_id join private.projects p on p.id=c.project_id
 join private.accounts a on a.auth_user_id=e.actor_id join public.profiles u on u.github_id=a.github_id
 where e.id=notice.event_id and cardinality(private.current_notice_reasons(notice))>0;
$$;

create function public.get_inbox_unread() returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 select jsonb_build_object('unread',count(*),'asOf',clock_timestamp()) into result from private.notifications n
 where n.recipient_id=actor and n.read_at is null and cardinality(private.current_notice_reasons(n))>0;
 return result;
end;$$;
grant execute on function public.get_inbox_unread() to authenticated;
create function public.list_inbox(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();point jsonb;cursor_time timestamptz;cursor_id uuid;result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if jsonb_typeof(input) is distinct from 'object' or not(input ? 'cursor') or (select count(*) from jsonb_object_keys(input))<>1 then raise exception using errcode='22023',message='Invalid inbox page.';end if;
 point:=input->'cursor';
 if point is distinct from 'null'::jsonb then
  if jsonb_typeof(point) is distinct from 'object' or not(point ?& array['createdAt','id']) or (select count(*) from jsonb_object_keys(point))<>2
   or jsonb_typeof(point->'createdAt') is distinct from 'string' or coalesce(point->>'createdAt','') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$'
   or coalesce(point->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='Invalid inbox cursor.';end if;
  cursor_time:=(point->>'createdAt')::timestamptz;cursor_id:=(point->>'id')::uuid;
 end if;
 with eligible as(select n.* from private.notifications n where n.recipient_id=actor and cardinality(private.current_notice_reasons(n))>0),
 candidates as(select * from eligible where cursor_time is null or (created_at,id)<(cursor_time,cursor_id) order by created_at desc,id desc limit 21),
 page as(select * from candidates order by created_at desc,id desc limit 20)
 select jsonb_build_object('unread',(select count(*) from eligible where read_at is null),'asOf',clock_timestamp(),
  'items',coalesce((select jsonb_agg(private.notice_json(p) order by p.created_at desc,p.id desc) from page p),'[]'),
  'nextCursor',case when (select count(*) from candidates)>20 then (select jsonb_build_object('createdAt',created_at,'id',id) from page order by created_at,id limit 1) else null end) into result;
 return result;
end;$$;
grant execute on function public.list_inbox(jsonb) to authenticated;
create function public.mark_notice_read(notice_id uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_active_member();notice private.notifications%rowtype;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 select * into notice from private.notifications where id=notice_id and recipient_id=actor for update;
 if not found or cardinality(private.current_notice_reasons(notice))=0 then raise exception using errcode='42501',message='This notice is unavailable.';end if;
 update private.notifications set read_at=coalesce(read_at,greatest(clock_timestamp(),created_at)) where id=notice.id;
 return true;
end;$$;
grant execute on function public.mark_notice_read(uuid) to authenticated;

create function public.get_comment_thread(project_id uuid,comment_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;root uuid;result jsonb;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 if auth.uid() is not null then actor:=private.require_active_member();end if;
 select coalesce(c.parent_id,c.id) into root from private.comments c where c.id=comment_id and c.project_id=get_comment_thread.project_id and private.comment_visible(c.id);
 if root is null then return null;end if;
 select jsonb_build_object('projectId',project_id,'asOf',clock_timestamp(),'contributors',private.feedback_contributors(project_id),
  'roots',jsonb_build_array(private.comment_json(root,actor)||jsonb_build_object('replies',coalesce((select jsonb_agg(private.comment_json(c.id,actor) order by c.created_at,c.id)
   from private.comments c where c.parent_id=root and private.comment_visible(c.id)),'[]'))),'nextCursor',null) into result;
 return result;
end;$$;
grant execute on function public.get_comment_thread(uuid,uuid) to anon,authenticated;

create function private.notifications_account_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from private.notifications n where n.recipient_id=old.auth_user_id or exists(select 1 from private.comment_events e where e.id=n.event_id and e.actor_id=old.auth_user_id);
 return old;
end;$$;
create trigger aaa_notifications_account_cleanup before delete on private.accounts for each row execute function private.notifications_account_cleanup();
create function private.notifications_project_cleanup() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.state='deleted' then delete from private.notifications n where exists(select 1 from private.comment_events e where e.id=n.event_id and e.project_id=new.id);end if;
 return new;
end;$$;
create trigger notifications_project_cleanup before update on private.projects for each row execute function private.notifications_project_cleanup();
commit;
