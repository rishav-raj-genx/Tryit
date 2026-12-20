-- Forward recovery: keep the private controls/audit and current pause state. Repair gates
-- in a new migration; never remove a pause, restriction, closure or queued cleanup to roll back.
begin;
create table private.operating_controls (
 singleton boolean primary key default true check(singleton),
 participation_paused boolean not null default false,
 public_message text not null default '',
 revision integer not null default 0 check(revision>=0),
 changed_at timestamptz not null default clock_timestamp(),
 check(char_length(public_message)<=160 and public_message !~ '[[:cntrl:]]'),
 check((participation_paused and btrim(public_message)<>'') or (not participation_paused and public_message=''))
);
insert into private.operating_controls(singleton) values(true);
create table private.operating_events (
 revision integer primary key check(revision>0),
 participation_paused boolean not null,
 public_message text not null,
 principal text not null,
 reason text not null check(char_length(reason) between 1 and 1000 and reason !~ '[[:cntrl:]]'),
 created_at timestamptz not null default clock_timestamp()
);
alter table private.operating_controls enable row level security;
alter table private.operating_events enable row level security;
revoke all on private.operating_controls,private.operating_events from public,anon,authenticated,service_role,supabase_auth_admin;
create policy operating_controls_operator_only on private.operating_controls as restrictive for all to anon,authenticated,service_role,supabase_auth_admin using(false) with check(false);
create policy operating_events_operator_only on private.operating_events as restrictive for all to anon,authenticated,service_role,supabase_auth_admin using(false) with check(false);
create function private.guard_operating_write() returns trigger language plpgsql set search_path='' as $$
begin
 if session_user not in ('postgres','supabase_admin') then raise exception using errcode='42501',message='Operating state is restricted to trusted infrastructure operators.';end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;
create trigger operating_controls_operator_only before insert or update or delete on private.operating_controls for each row execute function private.guard_operating_write();
create trigger operating_events_operator_only before insert or update or delete on private.operating_events for each row execute function private.guard_operating_write();


create function private.lock_participation() returns void language plpgsql set search_path='' as $$
begin
 perform pg_advisory_xact_lock_shared(hashtextextended('tryit:participation-control',0));
end;$$;
create function private.participation_open() returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select not participation_paused from private.operating_controls where singleton),false);
$$;
create function private.participation_open_for_write() returns boolean language plpgsql set search_path='' as $$
declare opened boolean;
begin
 perform private.lock_participation();
 select not participation_paused into opened from private.operating_controls where singleton for share;
 return coalesce(opened,false);
end;$$;
create function private.require_participation_open() returns void language plpgsql set search_path='' as $$
begin
 if not private.participation_open_for_write() then
  raise exception using errcode='PT503',message='New participation is temporarily paused. Reading, safety and account removal remain available.';
 end if;
end;$$;
create function public.get_operating_status() returns jsonb language plpgsql security definer set search_path='' as $$
declare control private.operating_controls%rowtype;
begin
 perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
 select * into control from private.operating_controls where singleton;
 if not found then raise exception using errcode='55000',message='Service status is unavailable.';end if;
 return jsonb_build_object('participationPaused',control.participation_paused,'message',control.public_message,'revision',control.revision,'changedAt',control.changed_at);
end;$$;
grant execute on function public.get_operating_status() to anon,authenticated;
create function public.assert_media_writes_open() returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform private.require_media_server();
 perform private.require_participation_open();
 return true;
end;$$;
grant execute on function public.assert_media_writes_open() to service_role;

create function private.operator_set_operating_mode(paused boolean,message text,reason text,expected_revision integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare control private.operating_controls%rowtype;clean_message text;clean_reason text;
begin
 if session_user not in ('postgres','supabase_admin') then raise exception using errcode='42501',message='A trusted infrastructure operator is required.';end if;
 clean_message:=btrim(message);clean_reason:=btrim(reason);
 if paused is null or clean_message is null or clean_reason is null or expected_revision is null or expected_revision<0
  or char_length(clean_message)>160 or clean_message ~ '[[:cntrl:]]'
  or char_length(clean_reason) not between 1 and 1000 or clean_reason ~ '[[:cntrl:]]'
  or (paused and clean_message='') or (not paused and clean_message<>'') then
  raise exception using errcode='22023',message='Use a bounded public pause message, private reason and current revision.';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('tryit:participation-control',0));
 select * into control from private.operating_controls where singleton for update;
 if not found then raise exception using errcode='55000',message='Operating controls require repair.';end if;
 if control.revision<>expected_revision then raise exception using errcode='40001',message='Operating mode changed. Reload the current revision.';end if;
 if control.participation_paused=paused and control.public_message=clean_message then return public.get_operating_status();end if;
 if control.revision=2147483647 then raise exception using errcode='54000',message='Operating revision requires maintenance.';end if;
 update private.operating_controls set participation_paused=paused,public_message=clean_message,revision=revision+1,changed_at=clock_timestamp() where singleton returning * into control;
 insert into private.operating_events(revision,participation_paused,public_message,principal,reason)
 values(control.revision,paused,clean_message,session_user,clean_reason);
 return public.get_operating_status();
end;$$;
revoke all on function private.operator_set_operating_mode(boolean,text,text,integer) from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function private.operator_set_operating_mode(boolean,text,text,integer) to postgres,supabase_admin;
create function private.operator_prune_operating_events() returns integer language plpgsql security definer set search_path='' as $$
declare removed integer;
begin
 if session_user not in ('postgres','supabase_admin') then raise exception using errcode='42501',message='A trusted infrastructure operator is required.';end if;
 delete from private.operating_events where created_at<clock_timestamp()-interval '180 days'
  and revision<(select c.revision from private.operating_controls c where singleton);
 get diagnostics removed=row_count;return removed;
end;$$;
revoke all on function private.operator_prune_operating_events() from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function private.operator_prune_operating_events() to postgres,supabase_admin;

-- Keep existing validation, permissions, receipts and lifecycle bodies. Every patch
-- requires one exact reviewed anchor; replay fails closed if a predecessor drifts.
do $$
declare patch record;target regprocedure;original text;updated text;definition text;before_acl aclitem[];before_owner oid;
begin
 for patch in select * from (values
  ('public.update_display_name(jsonb)', '  actor := private.require_active_member();', ' perform private.require_participation_open();', true),
  ('public.mutate_project(jsonb)', '  payload_hash:=sha256(convert_to(input::text,''UTF8''));',
   ' if operation in (''create'',''save'',''publish'') and not exists(select 1 from private.project_requests where actor=actor_id and request_id=request) then perform private.require_participation_open();end if;', true),
  ('public.reserve_project_image(jsonb)', ' if (select p.revision from private.projects p where p.id=project)<>revision then',
   ' perform private.require_participation_open();', false),
  ('public.claim_project_image(uuid)', ' perform private.require_media_server();', ' perform private.require_participation_open();', true),
  ('public.complete_project_image(jsonb)', ' perform private.require_media_server();', ' perform private.require_participation_open();', true),
  ('public.set_project_vote(jsonb)', ' if (select count(*) from private.vote_requests where actor_id=actor and created_at>clock_timestamp()-interval ''1 minute'')>=60 then',
   ' if wanted then perform private.require_participation_open();end if;', false),
  ('public.record_project_click(uuid)', ' actor:=private.lock_engagement_target(project_id);',
   ' if not private.participation_open_for_write() then return false;end if;', true),
  ('public.mutate_comment(jsonb)', ' if (select count(*) from private.comment_requests where actor_id=actor and created_at>clock_timestamp()-interval ''1 minute'')>=10',
   ' if operation<>''delete'' then perform private.require_participation_open();end if;', false),
  ('public.admit_repository(jsonb)', ' actor_id:=private.require_active_member();', ' perform private.require_participation_open();', true),
  ('public.admit_project_repository(jsonb)', ' select * into p from private.projects where id=(input->>''projectId'')::uuid for update;',
   ' perform private.require_participation_open();', false),
  ('public.claim_repository(uuid)', ' perform private.require_repository_server();', ' perform private.require_participation_open();', true),
  ('public.reserve_repository_attempt(uuid)', ' perform private.require_repository_server();',
   ' if not private.participation_open_for_write() then return false;end if;', true),
  ('public.activate_github_account()', '  result:=private.activate_github_account_base();',
   ' if not exists(select 1 from private.accounts where auth_user_id=auth.uid()) then perform private.require_participation_open();end if;', false),
  ('private.before_user_created(jsonb)', '  return ''{}''::jsonb;',
   ' if not private.participation_open_for_write() then return ''{"error":{"http_code":403,"message":"New registrations are temporarily paused."}}''::jsonb;end if;', false)
 ) as changes(signature,anchor,addition,after_anchor) loop
  target:=patch.signature::regprocedure;
  select p.prosrc,p.proacl,p.proowner,pg_get_functiondef(p.oid) into original,before_acl,before_owner,definition
   from pg_proc p where p.oid=target and p.prolang=(select oid from pg_language where lanname='plpgsql');
  if original is null or array_length(string_to_array(original,E'\nbegin\n'),1)<>2
   or array_length(string_to_array(original,patch.anchor),1)<>2
   or strpos(original,'private.lock_participation()')>0 then
   raise exception 'Reviewed participation gate anchor differs for %',patch.signature;
  end if;
  updated:=replace(original,E'\nbegin\n',E'\nbegin\n perform private.lock_participation();\n');
  updated:=replace(updated,patch.anchor,case when patch.after_anchor then patch.anchor||E'\n'||patch.addition else patch.addition||E'\n'||patch.anchor end);
  if array_length(string_to_array(definition,original),1)<>2 then raise exception 'Ambiguous function body for %',patch.signature;end if;
  execute replace(definition,original,updated);
  if exists(select 1 from pg_proc p where p.oid=target and (p.proowner<>before_owner or p.proacl is distinct from before_acl)) then
   raise exception 'Participation gate changed owner/ACL for %',patch.signature;
  end if;
 end loop;
 target:='public.get_project_repository(uuid)'::regprocedure;
 select p.prosrc,pg_get_functiondef(p.oid) into original,definition from pg_proc p where p.oid=target;
 if array_length(string_to_array(original,'''refreshAllowed'',p.repository_id is not null'),1)<>2 then raise exception 'Repository refresh projection anchor differs.';end if;
 updated:=replace(original,'''refreshAllowed'',p.repository_id is not null','''refreshAllowed'',private.participation_open() and p.repository_id is not null');
 execute replace(definition,original,updated);
end;$$;
commit;
